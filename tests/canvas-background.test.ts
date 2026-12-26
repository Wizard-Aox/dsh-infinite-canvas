/**
 * Background canvas engine tests: pure document commands, config-node input
 * resolution, UI-parity result placement/finalization, three-way merge and
 * revision-safe CanvasStore.update. Uses an isolated temp canvas root.
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CanvasStore } from '../src/canvas-store.ts'
import {
  addNodeToDocument,
  applyConfigTaskOutcome,
  applyCanvasDocumentCommand,
  connectNodesInDocument,
  mergeCanvasDocuments,
  placeConfigRun,
  resolveConfigNodeInputs,
  updateNodeInDocument,
  visibleCanvasNodes,
  type ConfigRunPlacementInput,
} from '../src/canvas-commands.ts'
import type { CanvasAssetRef, CanvasDocument } from '../src/protocol.ts'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const asset = (name: string): CanvasAssetRef => ({
  assetId: `${name}.png`, url: `/assets/${name}.png`, mime: 'image/png', bytes: 10, width: 512, height: 512,
  origin: 'upload', kind: 'image', name: `${name}.png`,
})

function fixture(overrides: Partial<CanvasDocument> = {}): CanvasDocument {
  return {
    version: 2, id: 'canvas-bg-test', title: '后台测试画布', revision: 1,
    viewport: { x: 10, y: 20, k: 1 }, background: 'dots',
    nodes: [], connections: [], createdAt: 100, updatedAt: 100,
    ...overrides,
  }
}

// 1. Pure add/update/connect semantics.
let doc = fixture()
const textA = addNodeToDocument(doc, { type: 'text', title: '提示词一', x: 10, y: 20, text: '第一行', font_size: 18 })
assert.equal(textA.node.type, 'text')
assert.equal(textA.node.width, 280)
assert.equal(textA.node.height, 150)
assert.equal(textA.document.nodes.length, 1)
textA.node.id = 'text-a'
// Node ids are created outside the pure function in the real tool; keep deterministic ids for this fixture.
doc = addNodeToDocument(doc, { id: 'text-a', type: 'text', title: '提示词一', x: 10, y: 20, text: '第一行', font_size: 18 }).document
const addedTextB = addNodeToDocument(doc, { id: 'text-b', type: 'text', title: '提示词二', x: 10, y: 200, text: '第二行' })
doc = addedTextB.document
const configAdded = addNodeToDocument(doc, {
  id: 'config-1', type: 'config', title: '主配置', x: 400, y: 80,
  model: 'gpt-image-2.6-sunburst', size: '3:2', quality: '1k', count: 2, mode: 'image',
})
doc = configAdded.document
assert.equal(configAdded.node.width, 320)
assert.equal(configAdded.node.height, 190)
assert.equal(configAdded.node.metadata?.status, 'idle')
doc = addNodeToDocument(doc, { id: 'img-1', type: 'image', title: '参考图一', x: 10, y: 400, asset: asset('ref-a') }).document
doc = addNodeToDocument(doc, { id: 'img-2', type: 'image', title: '参考图二', x: 10, y: 680, asset: asset('ref-b') }).document
// missing prompt rejected before any generation
assert.throws(() => resolveConfigNodeInputs(doc, 'config-1'), /has no prompt/)

// Direct incoming nodes follow connection order; annotation text nodes are ignored.
doc = connectNodesInDocument(doc, { connection_id: 'edge-1', from_node_id: 'text-a', to_node_id: 'config-1' }).document
// connect(img-2) before img-1 deliberately: reference order must be connection order.
doc = connectNodesInDocument(doc, { connection_id: 'edge-2', from_node_id: 'img-2', to_node_id: 'config-1' }).document
doc = connectNodesInDocument(doc, { connection_id: 'edge-3', from_node_id: 'text-b', to_node_id: 'config-1' }).document
doc = connectNodesInDocument(doc, { connection_id: 'edge-4', from_node_id: 'img-1', to_node_id: 'config-1' }).document
const resolved = resolveConfigNodeInputs(doc, 'config-1')
assert.equal(resolved.prompt, '第一行\n第二行')
assert.deepEqual(resolved.referenceNodes.map(node => node.id), ['img-2', 'img-1'])
assert.equal(resolved.size, '3:2')
assert.equal(resolved.count, 2)

// Explicit config prompt wins over connected text.
const prompted = updateNodeInDocument(doc, { node_id: 'config-1', prompt: '节点内的最终提示词' })
assert.equal(resolveConfigNodeInputs(prompted.document, 'config-1').prompt, '节点内的最终提示词')
doc = prompted.document

// Geometry edits and duplicate/invalid connections.
const moved = updateNodeInDocument(doc, { node_id: 'text-a', x: 123, y: 234, width: 400, title: '已移动' })
assert.deepEqual([moved.node.x, moved.node.y, moved.node.width, moved.node.title], [123, 234, 400, '已移动'])
doc = moved.document
assert.throws(() => updateNodeInDocument(doc, { node_id: 'text-a', prompt: 'x' }), /only update a config node|can only update/)
assert.throws(() => connectNodesInDocument(doc, { from_node_id: 'text-a', to_node_id: 'text-a' }), /itself/)
assert.throws(() => connectNodesInDocument(doc, { from_node_id: 'text-a', to_node_id: 'config-1' }), /already connected/)
assert.equal(applyCanvasDocumentCommand(doc, 'add_node', { type: 'sketch', id: 'sketch-1' }).node?.type, 'image')

// 2. UI-parity config run placement (deterministic ids).
let seq = 0
const run: ConfigRunPlacementInput = {
  taskId: 'task-1', prompt: '节点内的最终提示词', model: 'gpt-image-2.6-sunburst', channelId: 'codex',
  size: '3:2', quality: '1k', count: 2,
}
const placed = placeConfigRun(doc, 'config-1', run, () => `result-${++seq}`, () => `edge-r-${seq}`)
assert.equal(placed.nodes.length, 2)
assert.equal(placed.nodes[0]!.x, 400 + 320 + 80)
assert.equal(placed.nodes[0]!.y, 80)
assert.equal(placed.nodes[0]!.width, 240)
assert.equal(placed.nodes[0]!.height, 160)
assert.equal(placed.nodes[1]!.y, 80 + 160 + 48)
assert.equal(placed.connections.length, 2)
assert.ok(placed.connections.every(edge => edge.fromNodeId === 'config-1'))
assert.equal(placed.document.nodes.find(node => node.id === 'config-1')!.metadata?.prompt, '节点内的最终提示词')
assert.equal(placed.nodes[0]!.metadata?.status, 'generating')
assert.equal(placed.nodes[0]!.metadata?.sourceNodeId, 'config-1')
doc = placed.document

// 3. Result finalization fills placeholders, marks errors, appends extras connected to config.
const outA = asset('out-a'); const outB = asset('out-b'); const outC = asset('out-c')
const finalized = applyConfigTaskOutcome(doc, { taskId: 'task-1', status: 'completed', assets: [outA, outB, outC] }, () => `sibling-${++seq}`, () => `edge-s-${seq}`)
assert.equal(finalized.nodes.filter(node => node.metadata?.taskId === 'task-1' && node.metadata?.status === 'success').length, 3)
assert.equal(finalized.nodes.find(node => node.id === 'result-1')!.metadata?.asset?.assetId, 'out-a.png')
const extraNode = finalized.nodes.find(node => node.metadata?.taskId === 'task-1' && node.id !== 'result-1' && node.id !== 'result-2')
assert.ok(extraNode !== undefined && extraNode.metadata?.status === 'success')
const extraEdge = finalized.connections.find(edge => edge.toNodeId === extraNode!.id)
assert.ok(extraEdge !== undefined && extraEdge.fromNodeId === 'config-1')
assert.equal(applyConfigTaskOutcome(finalized, { taskId: 'task-1', status: 'completed', assets: [outA] }), finalized, 'idempotent when no generating placeholders remain')

let failedDoc = placeConfigRun(doc, 'config-1', { ...run, taskId: 'task-2' }, () => `fail-${++seq}`, () => `edge-f-${seq}`).document
failedDoc = applyConfigTaskOutcome(failedDoc, { taskId: 'task-2', status: 'failed', error: 'upstream down', assets: [] })
const failNodes = failedDoc.nodes.filter(node => node.metadata?.taskId === 'task-2')
assert.ok(failNodes.length === 2 && failNodes.every(node => node.metadata?.status === 'error' && node.metadata.error === 'upstream down'))

// 4. Three-way merge keeps host background edits and local UI edits.
const base = fixture({
  title: 'base', viewport: { x: 0, y: 0, k: 1 },
  nodes: [
    { id: 'n1', type: 'text', title: 'old', x: 0, y: 0, width: 280, height: 150, metadata: { text: 'hello' } },
    { id: 'n2', type: 'config', title: 'cfg', x: 300, y: 0, width: 320, height: 190, metadata: { prompt: 'base prompt', status: 'idle' } },
  ],
  connections: [{ id: 'e1', fromNodeId: 'n1', toNodeId: 'n2' }],
})
const local = {
  ...base, revision: 2, viewport: { x: 50, y: 60, k: 1.2 },
  nodes: [
    { ...base.nodes[0]!, x: 77, y: 88 },
    { ...base.nodes[1]!, metadata: { prompt: 'local prompt', status: 'idle' as const } },
    { id: 'local-new', type: 'text' as const, title: '本地新增', x: 0, y: 300, width: 280, height: 150, metadata: { text: 'user typed' } },
  ],
  connections: [...base.connections, { id: 'e-local', fromNodeId: 'local-new', toNodeId: 'n2' }],
}
const remote = {
  ...base, revision: 4, title: 'host renamed',
  nodes: [
    base.nodes[0]!,
    { ...base.nodes[1]!, metadata: { prompt: 'host prompt', model: 'gpt-image-2.6-sunburst', status: 'generating' as const, taskId: 't1' } },
    { id: 'remote-new', type: 'image' as const, title: '图片节点', x: 720, y: 0, width: 240, height: 160, metadata: { status: 'generating' as const, taskId: 't1' } },
  ],
  connections: [...base.connections, { id: 'e-remote', fromNodeId: 'n2', toNodeId: 'remote-new' }],
}
const merged = mergeCanvasDocuments(base, local, remote)
assert.equal(merged.title, 'host renamed')
assert.deepEqual(merged.viewport, local.viewport, 'local viewport preserved')
assert.ok(merged.nodes.some(node => node.id === 'local-new'), 'local new node kept')
assert.ok(merged.nodes.some(node => node.id === 'remote-new'), 'remote new node kept')
assert.deepEqual([merged.nodes.find(node => node.id === 'n1')!.x, merged.nodes.find(node => node.id === 'n1')!.y], [77, 88], 'local move kept')
assert.equal(merged.nodes.find(node => node.id === 'n2')!.metadata?.taskId, 't1', 'remote metadata kept')
assert.ok(merged.connections.some(edge => edge.id === 'e-remote'))
assert.ok(merged.connections.some(edge => edge.id === 'e-local'))

// 5. CanvasStore.update retries conflicting writers so all background updates survive.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-canvas-background-'))
try {
  const store = new CanvasStore(root)
  const created = await store.create('后台并发测试')
  const startRevision = created.revision
  const ids = Array.from({ length: 5 }, (_, index) => `bg-node-${index}`)
  await Promise.all(ids.map(id => store.update(created.id, current => addNodeToDocument(current, { id, type: 'text', text: id, x: 0, y: 0 }).document)))
  const afterConcurrent = await store.read(created.id)
  assert.ok(afterConcurrent !== undefined)
  assert.equal(afterConcurrent.revision, startRevision + ids.length)
  assert.deepEqual(ids.map(id => afterConcurrent.nodes.some(node => node.id === id)), [true, true, true, true, true])
  const unchanged = await store.update(created.id, current => current)
  assert.equal(unchanged.revision, afterConcurrent.revision, 'no-op updater does not bump revision')
  const updated = await store.update(created.id, current => updateNodeInDocument(current, { node_id: 'bg-node-0', x: 500, y: 600 }).document)
  assert.equal(updated.revision, afterConcurrent.revision + 1)
  assert.equal(updated.nodes.find(node => node.id === 'bg-node-0')!.x, 500)
} finally {
  await fs.rm(root, { recursive: true, force: true })
}
void PNG

// 6. Viewport culling for canvas virtualization.
const cullNodes: CanvasNode[] = [
  { id: 'in-view', type: 'text', title: 'in', x: 100, y: 100, width: 200, height: 100 },
  { id: 'in-margin', type: 'text', title: 'margin', x: 900, y: 100, width: 100, height: 100 },
  { id: 'far', type: 'text', title: 'far', x: 1500, y: 900, width: 200, height: 100 },
  { id: 'kept-selected', type: 'text', title: 'selected', x: -500, y: 1400, width: 200, height: 100 },
  { id: 'partly-out', type: 'text', title: 'partial', x: 760, y: 550, width: 200, height: 100 },
]
const straight = { x: 0, y: 0, k: 1 }
assert.deepEqual(visibleCanvasNodes(cullNodes, straight, { width: 800, height: 600 }, { marginPx: 100 }).map(n => n.id), ['in-view', 'in-margin', 'partly-out'])
assert.deepEqual(visibleCanvasNodes(cullNodes, straight, { width: 800, height: 600 }, { marginPx: 100, keepIds: new Set(['kept-selected']) }).map(n => n.id), ['in-view', 'in-margin', 'kept-selected', 'partly-out'])
// Translated + zoomed viewport: screen = world * k + viewport offset. With
// k=2, x=-200, y=-100 the visible world window is [100,500] × [50,350].
const zoomed = { x: -200, y: -100, k: 2 }
assert.deepEqual(visibleCanvasNodes(cullNodes, zoomed, { width: 800, height: 600 }, { marginPx: 0 }).map(n => n.id), ['in-view'])
// Unmeasured viewport renders everything so the first paint is never empty.
assert.deepEqual(visibleCanvasNodes(cullNodes, straight, { width: 0, height: 0 }).map(n => n.id), cullNodes.map(n => n.id))
assert.deepEqual(visibleCanvasNodes(cullNodes, { x: 0, y: 0, k: 0 }, { width: 800, height: 600 }, { marginPx: 0 }).map(n => n.id), ['in-view', 'partly-out'], 'invalid zoom falls back to 1')

console.log('canvas-background.test.ts: all background canvas/config-node tests passed')
