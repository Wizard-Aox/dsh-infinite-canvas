/**
 * Regression tests for the canvas -> conversation reference payload/codec.
 * The chip persists only ids; the model-visible block is built from the fresh
 * canvas document when the message is sent.
 */
import assert from 'node:assert/strict'
import {
  CANVAS_REFERENCE_SOURCE,
  CanvasNodeReferenceError,
  buildCanvasNodeReferenceText,
  canvasReferenceChipLabel,
  canvasReferenceClipboardText,
  decodeCanvasNodeRef,
  encodeCanvasNodeRef,
} from '../src/canvas-reference.ts'
import type { CanvasDocument, CanvasNode } from '../src/protocol.ts'

function docWith(nodes: CanvasNode[]): CanvasDocument {
  const now = 1_700_000_000_000
  return {
    version: 2,
    id: 'canvas-1',
    title: '八云紫',
    revision: 1,
    viewport: { k: 1, x: 0, y: 0 },
    background: 'dots',
    nodes,
    connections: [],
    createdAt: now,
    updatedAt: now,
  }
}

const base = { x: 0, y: 0, width: 320, height: 190 }

// 1. Encode/decode round-trip and malformed payloads.
const encoded = encodeCanvasNodeRef('canvas-1', 'node-a')
assert.deepEqual(decodeCanvasNodeRef(encoded), { canvasId: 'canvas-1', nodeId: 'node-a' })
assert.equal(decodeCanvasNodeRef('not json'), undefined)
assert.equal(decodeCanvasNodeRef('{"v":2,"canvasId":"c","nodeId":"n"}'), undefined)
assert.equal(decodeCanvasNodeRef('{"v":1,"canvasId":"","nodeId":"n"}'), undefined)
assert.equal(decodeCanvasNodeRef('{"v":1,"canvasId":"c","nodeId":" "}'), undefined)

// 2. Chip label / clipboard projections.
assert.equal(canvasReferenceChipLabel('八云紫', 'F1 终稿'), '画布「八云紫」· F1 终稿')
assert.equal(canvasReferenceChipLabel('', '  '), '画布节点：未命名节点')
assert.equal(canvasReferenceClipboardText(encoded), '@canvas-node:node-a')
assert.equal(canvasReferenceClipboardText('broken'), '@canvas-node')
assert.equal(CANVAS_REFERENCE_SOURCE, 'infinite-canvas-node')

// 3. Text node: full text inline, identity fields and source name.
const textDoc = docWith([{ ...base, id: 'node-text', type: 'text', title: '角色设定', metadata: { text: '金色长发，白色帽饰，紫白裙装' } }])
const textBlock = buildCanvasNodeReferenceText(textDoc, 'node-text')
assert.match(textBlock, /^\[无限画布节点引用\]/)
assert.ok(textBlock.includes('画布：八云紫'))
assert.ok(textBlock.includes('canvas_id：canvas-1'))
assert.ok(textBlock.includes('node_id：node-text'))
assert.ok(textBlock.includes('节点：角色设定'))
assert.ok(textBlock.includes('金色长发，白色帽饰，紫白裙装'))
assert.ok(textBlock.endsWith('[/无限画布节点引用]'))

// 4. Config node: prompt + generation settings.
const configDoc = docWith([{
  ...base, id: 'node-config', type: 'config', title: 'GPT 首稿配置',
  metadata: { prompt: '左向行走 F2', model: 'gpt-image-2.6-sunburst', size: '3:4', quality: '2k', count: 2, mode: 'image' },
}])
const configBlock = buildCanvasNodeReferenceText(configDoc, 'node-config')
assert.ok(configBlock.includes('节点提示词：'))
assert.ok(configBlock.includes('左向行走 F2'))
assert.ok(configBlock.includes('模型=gpt-image-2.6-sunburst'))
assert.ok(configBlock.includes('画幅=3:4'))
assert.ok(configBlock.includes('质量=2k'))
assert.ok(configBlock.includes('张数=2'))

// 5. Image node: metadata + explicit canvas_view guidance rather than claiming pixels are inline.
const imageDoc = docWith([{
  ...base, id: 'node-image', type: 'image', title: 'F1 采用稿',
  metadata: {
    status: 'success', prompt: '八云紫左向行走', model: 'nano-banana-pro',
    asset: { assetId: 'asset-1', url: '/api/dsh-imagegen/canvas/asset/asset-1', mime: 'image/jpeg', bytes: 42000, width: 896, height: 1195, origin: 'generated' },
  },
}])
const imageBlock = buildCanvasNodeReferenceText(imageDoc, 'node-image')
assert.ok(imageBlock.includes('图片状态：success'))
assert.ok(imageBlock.includes('896×1195'))
assert.ok(imageBlock.includes('asset_id=asset-1'))
assert.ok(imageBlock.includes('节点提示词：'))
assert.ok(imageBlock.includes('八云紫左向行走'))
assert.ok(imageBlock.includes('图片像素内容不包含在这段文字中'))
assert.ok(imageBlock.includes('canvas_view'))
assert.ok(imageBlock.includes('node_ids=["node-image"]'))
assert.ok(!imageBlock.includes('data:image'))

// 6. File node: file info + bounded text preview.
const fileDoc = docWith([{
  ...base, id: 'node-file', type: 'file', title: '设定.txt',
  metadata: { asset: { assetId: 'asset-f', url: '/api/file', mime: 'text/plain', bytes: 5, width: 0, height: 0, origin: 'upload', kind: 'file', name: '设定.txt', textPreview: '浅金色头发' } },
}])
const fileBlock = buildCanvasNodeReferenceText(fileDoc, 'node-file')
assert.ok(fileBlock.includes('文件信息：设定.txt'))
assert.ok(fileBlock.includes('text/plain'))
assert.ok(fileBlock.includes('浅金色头发'))

// 7. Long content is bounded with a truncation notice.
const longDoc = docWith([{ ...base, id: 'node-long', type: 'text', title: '长文本', metadata: { text: '字'.repeat(15000) } }])
const longBlock = buildCanvasNodeReferenceText(longDoc, 'node-long')
assert.ok(longBlock.includes('已截断'))
assert.ok(longBlock.length < 13000)

// 8. Missing node reports a structured error (codec maps it to a send-time error).
assert.throws(
  () => buildCanvasNodeReferenceText(textDoc, 'missing-node'),
  (error: unknown) => error instanceof CanvasNodeReferenceError && error.code === 'node-missing',
)

console.log('canvas-reference.test.ts: all canvas reference codec tests passed')
