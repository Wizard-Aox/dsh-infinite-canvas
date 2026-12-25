/**
 * Host-side regression tests for the Agent canvas command bridge.
 * Runs without DSH or a browser; the queue is the contract between host-side
 * Agent tools and the open CanvasWorkspace.
 */
import assert from 'node:assert/strict'
import { CanvasPresence } from '../src/canvas-presence.ts'
import type { CanvasDocument } from '../src/protocol.ts'

function documentFixture(): CanvasDocument {
  return {
    version: 2,
    id: 'agent-bridge-test',
    title: '测试画布',
    revision: 1,
    viewport: { x: 0, y: 0, k: 1 },
    background: 'dots',
    nodes: [],
    connections: [],
    createdAt: 1,
    updatedAt: 1,
  }
}

const presence = new CanvasPresence()
await assert.rejects(() => presence.enqueueAgentCommand('connect', { from_node_id: 'a', to_node_id: 'b' }), /canvas is not open/i)

presence.update({ document: documentFixture(), selectedIds: [] })
const pending = presence.enqueueAgentCommand('add_node', { id: 'node-agent-test', type: 'text', text: 'hello' })
const delivered = presence.pollAgentCommands()
assert.equal(delivered.length, 1)
assert.equal(delivered[0]!.action, 'add_node')
assert.equal(delivered[0]!.payload.type, 'text')
assert.equal(presence.pollAgentCommands().length, 0, 'delivered commands are not re-sent')
assert.equal(presence.completeAgentCommand({ id: delivered[0]!.id, ok: true, result: { node_id: 'node-agent-test' } }), true)
assert.deepEqual(await pending, { node_id: 'node-agent-test' })
assert.equal(presence.completeAgentCommand({ id: delivered[0]!.id, ok: true }), false, 'unknown reports are ignored')

const rejected = presence.enqueueAgentCommand('connect', { from_node_id: 'a', to_node_id: 'b' })
const [rejectedCommand] = presence.pollAgentCommands()
assert.ok(rejectedCommand !== undefined)
assert.equal(presence.completeAgentCommand({ id: rejectedCommand.id, ok: false, error: '这两个节点已经连接' }), true)
await assert.rejects(() => rejected, /已经连接/)

const cleared = presence.enqueueAgentCommand('update_node', { node_id: 'node-agent-test' })
presence.pollAgentCommands()
presence.clear()
await assert.rejects(() => cleared, /canvas was closed/i)
assert.equal(presence.read(), null)
assert.equal(presence.pollAgentCommands().length, 0)

console.log('agent-presence.test.ts: all Agent canvas bridge tests passed')
