/**
 * Bridge tests for referencing a canvas node in a DSH conversation draft.
 * Uses a fake Client context to verify conversation filtering, insert ordering
 * (insert first, then navigate/focus) and the send-time codec behavior without
 * touching a real conversation or browser storage.
 */
import assert from 'node:assert/strict'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import {
  createCanvasConversationBridge,
  createCanvasReferenceInputSource,
} from '../src/client/canvas-conversation.ts'
import { CANVAS_REFERENCE_SOURCE, decodeCanvasNodeRef } from '../src/canvas-reference.ts'
import type { CanvasDocument } from '../src/protocol.ts'
import type { ImageGenApi } from '../src/client/api.ts'

const sessionsById: Record<string, Record<string, unknown>> = {
  's-new': { sessionId: 's-new', displayTitle: 'Walk8 左向行走', updatedAt: 300, running: true, cwd: 'E:\\ECR' },
  's-old': { sessionId: 's-old', title: '旧对话', updatedAt: 100, running: false, cwd: 'E:\\ECR\\设计' },
  's-proj': { sessionId: 's-proj', updatedAt: 200, running: false, cwd: 'C:\\notes' },
  's-blank': { sessionId: 's-blank', title: '新对话', updatedAt: 400, blank: true },
  's-archived': { sessionId: 's-archived', title: '已归档', updatedAt: 500 },
  's-sub': { sessionId: 's-sub', title: '子代理', updatedAt: 600, origin: 'subagent' },
  's-side': { sessionId: 's-side', title: '旁支', updatedAt: 650, origin: 'side' },
}

function notifying<T>(initial: T): { value: T; listeners: Set<() => void>; getSnapshot(): T; subscribe(fn: () => void): () => void; notify(): void } {
  return {
    value: initial,
    listeners: new Set(),
    getSnapshot() { return this.value },
    subscribe(fn) { this.listeners.add(fn); return () => { this.listeners.delete(fn) } },
    notify() { for (const fn of [...this.listeners]) fn() },
  }
}

const sessionsList = notifying({
  ids: Object.keys(sessionsById),
  byId: sessionsById,
  phase: 'ready',
  projectionsBySession: {
    's-proj': { values: { title: '投影标题对话' } },
  },
})
const workspacesList = notifying({
  items: [
    { workspaceId: 'ws-1', title: 'ECR 工作区', sessionIds: ['s-new', 's-old'] },
  ],
  archivedSessionIds: ['s-archived'],
})

interface EventLog { events: string[] }
const log: EventLog = { events: [] }
let canInsert = true
let acceptInsert = true
let lastReferences: Array<Record<string, unknown>> | undefined
let lastInputContext: unknown
let lastUsingOptions: Record<string, unknown> | undefined
let lastFocusCount = 0
let activeShell = true

const input = {
  canInsertReferences() { log.events.push('canInsert'); return canInsert },
  addReferences(references: Array<Record<string, unknown>>) {
    log.events.push('addReferences')
    if (!acceptInsert) return false
    lastReferences = references
    return true
  },
  focus() { log.events.push('focus'); lastFocusCount += 1 },
}

const services: Record<string, unknown> = {
  sessions: {
    list: sessionsList,
    async using(target: string, options: Record<string, unknown>, operation: (reference: unknown) => Promise<unknown> | unknown) {
      log.events.push(`using-start:${target}`)
      lastUsingOptions = options
      try {
        return await operation({
          ready: Promise.resolve(),
          binding: {
            ctx: { sentinel: 'target-session-scope' },
            session: { getSnapshot: () => ({ removed: false, subagent: null }) },
          },
        })
      } finally {
        log.events.push('using-release')
      }
    },
  },
  conversation: {
    input: {
      for(actx: unknown) {
        log.events.push('input-for')
        lastInputContext = actx
        return input
      },
    },
  },
  workspaces: { list: workspacesList },
  uiWorkspace: {
    openSession(target: string) {
      log.events.push(`openSession:${target}`)
      assert.equal(activeShell, true, 'session must still be retained when navigation starts')
    },
  },
}

const fakeCtx = { get(name: string) { return services[name] } } as unknown as ClientContext
const fakeApi = {
  async canvasRead() {
    return {
      version: 2, id: 'canvas-1', title: '八云紫', revision: 1,
      viewport: { k: 1, x: 0, y: 0 }, background: 'dots', connections: [], createdAt: 0, updatedAt: 0,
      nodes: [{ id: 'node-a', type: 'text', title: '角色设定', x: 0, y: 0, width: 200, height: 100, metadata: { text: '金色长发，白帽，紫白裙。' } }],
    } as CanvasDocument
  },
} as unknown as ImageGenApi

const bridge = createCanvasConversationBridge(fakeCtx, fakeApi)

// 1. Conversation list: filter blank/archived/subagent/side, resolve title/workspace, newest first.
const listed = bridge.listConversations()
assert.deepEqual(listed.map(item => item.id), ['s-new', 's-proj', 's-old'])
assert.equal(listed[0]!.title, 'Walk8 左向行走')
assert.equal(listed[0]!.workspace, 'ECR 工作区')
assert.equal(listed[0]!.running, true)
assert.equal(listed[1]!.title, '投影标题对话')
assert.equal(listed[1]!.workspace, 'notes')
assert.equal(listed[2]!.title, '旧对话')

// 2. Subscription follows both session and workspace sources.
let notified = 0
const unsubscribe = bridge.subscribeConversations(() => { notified += 1 })
sessionsList.notify()
workspacesList.notify()
assert.equal(notified, 2)
unsubscribe()
sessionsList.notify()
assert.equal(notified, 2)

// 3. Successful insertion: append chip to draft, then open the target conversation, then focus.
await bridge.referenceNode('s-new', { canvasId: 'canvas-1', nodeId: 'node-a', label: '画布「八云紫」· 角色设定' })
assert.deepEqual(log.events, ['using-start:s-new', 'input-for', 'canInsert', 'addReferences', 'openSession:s-new', 'focus', 'using-release'])
assert.deepEqual(lastUsingOptions, { source: 'infiniteCanvasReference' })
assert.deepEqual(lastInputContext, { sentinel: 'target-session-scope' })
assert.equal(lastFocusCount, 1)
assert.equal(lastReferences?.length, 1)
const chip = lastReferences![0]!
assert.equal(chip.source, CANVAS_REFERENCE_SOURCE)
assert.equal(chip.label, '画布「八云紫」· 角色设定')
assert.equal(chip.clipboardText, '@canvas-node:node-a')
const decoded = decodeCanvasNodeRef(String(chip.ref))
assert.deepEqual(decoded, { canvasId: 'canvas-1', nodeId: 'node-a' })

// 4. Codec serializes the same chip into the current node text at send time.
const source = createCanvasReferenceInputSource(fakeApi)
assert.equal(source.trigger, '@')
assert.equal(source.name, CANVAS_REFERENCE_SOURCE)
assert.deepEqual(await source.candidates(), [])
assert.equal(source.codec.clipboardText(String(chip.ref)), '@canvas-node:node-a')
const serialized = await source.codec.serialize(String(chip.ref), new AbortController().signal)
assert.ok(serialized.includes('画布：八云紫'))
assert.ok(serialized.includes('节点：角色设定'))
assert.ok(serialized.includes('金色长发，白帽，紫白裙。'))

// 5. Blocked target: reject before opening any conversation; the retain is released.
log.events = []
canInsert = false
await assert.rejects(
  () => bridge.referenceNode('s-new', { canvasId: 'canvas-1', nodeId: 'node-a', label: 'x' }),
  /不可编辑/,
)
assert.deepEqual(log.events, ['using-start:s-new', 'input-for', 'canInsert', 'using-release'])
canInsert = true

// 6. Editor refuses insertion: report failure, do not navigate.
log.events = []
acceptInsert = false
await assert.rejects(
  () => bridge.referenceNode('s-new', { canvasId: 'canvas-1', nodeId: 'node-a', label: 'x' }),
  /无法写入/,
)
assert.deepEqual(log.events, ['using-start:s-new', 'input-for', 'canInsert', 'addReferences', 'using-release'])
acceptInsert = true

// 7. Missing target session / missing services fail clearly.
await assert.rejects(
  () => bridge.referenceNode('does-not-exist', { canvasId: 'canvas-1', nodeId: 'node-a', label: 'x' }),
  /不存在或已被删除/,
)
const offlineBridge = createCanvasConversationBridge({ get() { return undefined } } as unknown as ClientContext, fakeApi)
assert.deepEqual(offlineBridge.listConversations(), [])
await assert.rejects(
  () => offlineBridge.referenceNode('s-new', { canvasId: 'canvas-1', nodeId: 'node-a', label: 'x' }),
  /暂不可用/,
)

// 8. Codec rejects malformed refs and aborted sends.
await assert.rejects(() => source.codec.serialize('bad-ref', new AbortController().signal), /无效/)
const aborted = new AbortController()
aborted.abort()
await assert.rejects(() => source.codec.serialize(String(chip.ref), aborted.signal), /abort/i)

console.log('canvas-conversation.test.ts: all canvas conversation bridge tests passed')
