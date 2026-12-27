/**
 * Module-scoped runtime shared between the plugin entry (apply) and the
 * canvas-only main panel. Keeps the canvas component free of plugin bootstrap
 * details while sharing one settings scope with the settings page.
 */
import type { ImageGenApi } from './api.ts'
import type { ImageGenScope } from './settings-scope.ts'
import type { CanvasConversationBridge } from './canvas-conversation.ts'

export interface InfiniteCanvasRuntime {
  api: ImageGenApi
  scope: ImageGenScope
  /** Native DSH conversation integration for "引用到对话". */
  conversation: CanvasConversationBridge
}

let runtime: InfiniteCanvasRuntime | undefined

export function setInfiniteCanvasRuntime(next: InfiniteCanvasRuntime | undefined): void {
  runtime = next
}

export function getInfiniteCanvasRuntime(): InfiniteCanvasRuntime | undefined {
  return runtime
}
