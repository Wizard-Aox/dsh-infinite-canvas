/**
 * Bridge between the infinite canvas and DSH conversations.
 *
 * - Lists references the Client session catalogue exposes (titles, workspace,
 *   recent activity) for the canvas conversation picker.
 * - Inserts a native conversation draft reference chip into a target Session's
 *   composer without sending the message.
 * - Registers the matching input-trigger reference codec: when the user later
 *   sends that message, the codec reads the fresh canvas document and expands
 *   the chip into a structured context block for the model.
 *
 * The host-side canvas tools (canvas_state / canvas_view) stay the source of
 * truth for images and surrounding graph context; the reference payload only
 * carries the canvas id + node id.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { ImageGenApi } from './api.ts'
import { errorMessage, tt } from './helpers.ts'
import {
  CANVAS_REFERENCE_SOURCE,
  CanvasNodeReferenceError,
  buildCanvasNodeReferenceText,
  canvasReferenceClipboardText,
  decodeCanvasNodeRef,
  encodeCanvasNodeRef,
} from '../canvas-reference.ts'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A temporary retain while inserting a canvas node reference into a draft. */
    infiniteCanvasReference: unknown
  }
}

export interface CanvasConversationSummary {
  id: string
  title: string
  workspace?: string
  updatedAt: number
  running: boolean
}

export interface CanvasConversationBridge {
  /** Current conversations suitable as reference targets (non-blank, non-archived, non-subagent). */
  listConversations(): CanvasConversationSummary[]
  /** Observe changes to the conversation list while the picker is open. */
  subscribeConversations(listener: () => void): () => void
  /**
   * Insert a canvas-node reference chip into the target conversation draft and
   * navigate to that conversation. Does not send a message.
   */
  referenceNode(targetSessionId: string, request: { canvasId: string; nodeId: string; label: string }): Promise<void>
}

interface ObservableLike<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface SessionSummaryLike {
  sessionId?: string
  displayTitle?: string
  title?: string
  updatedAt?: number
  running?: boolean
  blank?: boolean
  origin?: string
  parentSessionId?: string
  cwd?: string
  projectionValues?: { title?: string | null }
}

interface SessionListStateLike {
  ids?: string[]
  byId?: Record<string, SessionSummaryLike>
  phase?: string
  projectionsBySession?: Record<string, { values?: { title?: string | null } }>
}

interface WorkspaceItemLike {
  workspaceId?: string
  title?: string
  sessionIds?: readonly string[]
}

interface WorkspaceListStateLike {
  items?: WorkspaceItemLike[]
  archivedSessionIds?: readonly string[]
}

interface SessionBindingLike {
  ctx?: unknown
  session?: { getSnapshot?: () => { removed?: boolean; subagent?: unknown } }
}

interface SessionReferenceLike {
  ready?: Promise<unknown>
  binding?: SessionBindingLike
}

interface SessionsServiceLike {
  list?: ObservableLike<SessionListStateLike>
  using?<T>(
    target: string,
    options: { source: string; connection?: boolean },
    operation: (reference: SessionReferenceLike) => T | Promise<T>,
  ): Promise<T>
}

interface WorkspacesServiceLike {
  list?: ObservableLike<WorkspaceListStateLike>
}

interface SessionInputLike {
  canInsertReferences?: () => boolean
  addReferences?: (references: ReadonlyArray<{
    source: string
    ref: string
    label: string
    clipboardText: string
  }>) => boolean
  focus?: () => void
}

interface ConversationServiceLike {
  input?: { for?: (actx: unknown) => SessionInputLike }
}

interface UiWorkspaceServiceLike {
  openSession?: (target: string) => void
}

export interface InputTriggerServiceLike {
  registerSource(source: unknown): () => void
}

export interface CanvasReferenceInputSourceLike {
  trigger: '@'
  name: string
  order: number
  showGroupTitle: boolean
  candidates: () => Promise<never[]>
  onPick: () => undefined
  codec: {
    clipboardText(ref: string): string
    serialize(ref: string, signal: AbortSignal): Promise<string>
  }
}

function getService<T>(ctx: ClientContext, name: string): T | undefined {
  try {
    return ctx.get(name) as T | undefined
  } catch {
    return undefined
  }
}

function basename(path: string | undefined): string | undefined {
  if (path === undefined) return undefined
  const trimmed = path.replace(/[\\/]+$/, '')
  if (trimmed === '') return undefined
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] || undefined
}

function safeSnapshot<T>(source: ObservableLike<T> | undefined): T | undefined {
  if (source === undefined || typeof source.getSnapshot !== 'function') return undefined
  try {
    return source.getSnapshot()
  } catch {
    return undefined
  }
}

function conversationTitle(id: string, summary: SessionSummaryLike, list: SessionListStateLike): string {
  const candidates: unknown[] = [
    summary.displayTitle,
    summary.title,
    summary.projectionValues?.title,
    list.projectionsBySession?.[id]?.values?.title,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return ''
}

function buildConversationList(ctx: ClientContext): CanvasConversationSummary[] {
  const sessions = getService<SessionsServiceLike>(ctx, 'sessions')
  const list = safeSnapshot(sessions?.list)
  if (list === undefined) return []
  const workspaces = getService<WorkspacesServiceLike>(ctx, 'workspaces')
  const workspaceList = safeSnapshot(workspaces?.list)
  const archived = new Set<string>(Array.isArray(workspaceList?.archivedSessionIds) ? workspaceList.archivedSessionIds : [])
  const workspaceBySession = new Map<string, string>()
  for (const workspace of workspaceList?.items ?? []) {
    if (workspace.workspaceId === undefined) continue
    const label = typeof workspace.title === 'string' ? workspace.title.trim() : ''
    for (const sessionId of workspace.sessionIds ?? []) {
      if (label !== '') workspaceBySession.set(sessionId, label)
    }
  }
  const ids = Array.isArray(list.ids) ? list.ids : []
  const rows: CanvasConversationSummary[] = []
  for (const id of ids) {
    const summary = list.byId?.[id]
    if (summary === undefined) continue
    if (archived.has(id)) continue
    // Mirror the sidebar's conversation visibility: subagent and side-session
    // rows are not ordinary conversations and blank Sessions are drafts only.
    if (summary.origin === 'subagent' || summary.origin === 'side') continue
    if (summary.blank === true) continue
    const title = conversationTitle(id, summary, list)
    const workspace = workspaceBySession.get(id) ?? basename(summary.cwd)
    rows.push({
      id,
      title,
      ...(workspace === undefined || workspace === '' ? {} : { workspace }),
      updatedAt: typeof summary.updatedAt === 'number' ? summary.updatedAt : 0,
      running: summary.running === true,
    })
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt)
  return rows
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return
  const reason: unknown = signal.reason
  if (reason instanceof Error) throw reason
  throw new DOMException('Aborted', 'AbortError')
}

/** Register the reference codec used when a referenced canvas node is sent. */
export function createCanvasReferenceInputSource(api: ImageGenApi): CanvasReferenceInputSourceLike {
  return {
    trigger: '@',
    name: CANVAS_REFERENCE_SOURCE,
    // We do not add another @ completion source: inserting happens from the
    // canvas context menu. A high order keeps it out of the way if listed.
    order: 1000,
    showGroupTitle: false,
    candidates: async () => [],
    onPick: () => undefined,
    codec: {
      clipboardText: canvasReferenceClipboardText,
      async serialize(ref, signal) {
        const payload = decodeCanvasNodeRef(ref)
        if (payload === undefined) throw new Error(tt('canvas.reference.error.invalid'))
        throwIfAborted(signal)
        let document
        try {
          document = await api.canvasRead(payload.canvasId)
        } catch (error) {
          throw new Error(tt('canvas.reference.error.readFailed', { message: errorMessage(error) }))
        }
        throwIfAborted(signal)
        try {
          return buildCanvasNodeReferenceText(document, payload.nodeId)
        } catch (error) {
          if (error instanceof CanvasNodeReferenceError && error.code === 'node-missing') {
            throw new Error(tt('canvas.reference.error.nodeMissing'))
          }
          throw error
        }
      },
    },
  }
}

export function registerCanvasReferenceSource(
  triggerService: InputTriggerServiceLike | undefined,
  api: ImageGenApi,
): () => void {
  if (triggerService === undefined || typeof triggerService.registerSource !== 'function') return () => {}
  return triggerService.registerSource(createCanvasReferenceInputSource(api))
}

export function createCanvasConversationBridge(ctx: ClientContext, api: ImageGenApi): CanvasConversationBridge {
  return {
    listConversations() {
      return buildConversationList(ctx)
    },

    subscribeConversations(listener) {
      const cleanups: Array<() => void> = []
      const sessions = getService<SessionsServiceLike>(ctx, 'sessions')
      const workspaces = getService<WorkspacesServiceLike>(ctx, 'workspaces')
      for (const source of [sessions?.list, workspaces?.list]) {
        if (source === undefined || typeof source.subscribe !== 'function') continue
        try {
          const unsubscribe = source.subscribe(listener)
          if (typeof unsubscribe === 'function') cleanups.push(unsubscribe)
        } catch { /* optional subscription */ }
      }
      return () => {
        for (const cleanup of cleanups) {
          try { cleanup() } catch { /* best effort */ }
        }
      }
    },

    async referenceNode(targetSessionId, request) {
      const sessions = getService<SessionsServiceLike>(ctx, 'sessions')
      const conversation = getService<ConversationServiceLike>(ctx, 'conversation')
      const uiWorkspace = getService<UiWorkspaceServiceLike>(ctx, 'uiWorkspace')
      if (sessions?.using === undefined || conversation?.input?.for === undefined) {
        throw new Error(tt('canvas.reference.error.unavailable'))
      }
      if (typeof uiWorkspace?.openSession !== 'function') {
        throw new Error(tt('canvas.reference.error.unavailable'))
      }
      const target = safeSnapshot(sessions.list)?.byId?.[targetSessionId]
      if (target === undefined) throw new Error(tt('canvas.reference.error.sessionMissing'))

      const ref = encodeCanvasNodeRef(request.canvasId, request.nodeId)
      let inserted = false
      await sessions.using(targetSessionId, { source: 'infiniteCanvasReference' }, async reference => {
        await reference.ready
        const binding = reference.binding
        if (binding?.ctx === undefined) throw new Error(tt('canvas.reference.error.sessionMissing'))
        if (binding.session?.getSnapshot?.().removed === true) {
          throw new Error(tt('canvas.reference.error.sessionMissing'))
        }
        const input = conversation.input?.for?.(binding.ctx)
        if (input === undefined) throw new Error(tt('canvas.reference.error.unavailable'))
        if (input.canInsertReferences?.() === false) {
          throw new Error(tt('canvas.reference.error.notEditable'))
        }
        if (typeof input.addReferences !== 'function') {
          throw new Error(tt('canvas.reference.error.unavailable'))
        }
        const accepted = input.addReferences([{
          source: CANVAS_REFERENCE_SOURCE,
          ref,
          label: request.label,
          clipboardText: canvasReferenceClipboardText(ref),
        }])
        if (!accepted) throw new Error(tt('canvas.reference.error.insertFailed'))
        inserted = true

        // Switch to the target conversation while the reference is still
        // retained. Mounting DefaultConversationViews binds draft persistence
        // and flushes the current draft (including our new chip) to storage.
        try {
          uiWorkspace.openSession!(targetSessionId)
        } catch (error) {
          throw new Error(`${tt('canvas.reference.error.openFailed', { message: errorMessage(error) })}`)
        }
        // Give the conversation shell a moment to mount and bind persistence
        // before this temporary retain is released, then focus its composer.
        await new Promise<void>(resolve => { setTimeout(resolve, 140) })
        try { input.focus?.() } catch { /* focus is a convenience */ }
      })
      if (!inserted) throw new Error(tt('canvas.reference.error.insertFailed'))
    },
  }
}
