/**
 * Canvas-first root panel for dsh-infinite-canvas.
 *
 * The standalone plugin intentionally mounts ONLY the infinite canvas in the
 * main workspace. Studio, gallery history and chat panels from upstream are not
 * part of this surface; the canvas still receives the small amount of runtime
 * state it needs (model groups, connection readiness, recent tasks, history and
 * gallery entries for the in-canvas image picker).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CanvasWorkspace } from './CanvasWorkspace.tsx'
import type { ImageGenApi } from './api.ts'
import { EDIT_REFERENCE_LIMIT, upstreamEditReferenceLimit } from '../edit-reference-policy.ts'
import type { GenerationTask, HistoryEntry as HistoryEntryType, SubscriptionProvider } from '../protocol.ts'
import { SUBSCRIPTION_API } from '../protocol.ts'
import type { ImageGenConfig, ImageGenScope } from './settings-scope.ts'
import { imageModelOptions } from './settings-scope.ts'
import { useImageGenLanguageTick } from './use-language.ts'
import { tt } from './helpers.ts'
import { openImageGenConfig } from './config-entry.tsx'
import css from './canvas-main.module.css'
import { getInfiniteCanvasRuntime } from './canvas-runtime.ts'
import type { CanvasConversationBridge } from './canvas-conversation.ts'

type SubscriptionChannelState = 'logged-in' | 'logged-out' | 'unknown'

const INITIAL_SUBSCRIPTION_STATES: Record<SubscriptionProvider, SubscriptionChannelState> = {
  'chatgpt-sub': 'unknown',
  'grok-sub': 'unknown',
  'google-sub': 'unknown',
  'openrouter-sub': 'unknown',
}

/** Read the current config from the shared settings scope snapshot. */
function useConfig(scope: ImageGenScope): ImageGenConfig | undefined {
  const [value, setValue] = useState(scope.getSnapshot().value)
  useEffect(() => {
    setValue(scope.getSnapshot().value)
    return scope.subscribe(() => { setValue(scope.getSnapshot().value) })
  }, [scope])
  return value
}

/** Re-render when redacted per-channel secret flags change. */
function useSecretVersion(scope: ImageGenScope): void {
  const [, setVersion] = useState(0)
  useEffect(() => {
    setVersion(value => value + 1)
    return scope.subscribeSecretSets(() => setVersion(value => value + 1))
  }, [scope])
}

/**
 * Minimal state bridge for the canvas. Polling is intentionally small and
 * scoped to the canvas's actual needs:
 * - tasks: in-flight/completed image generation cards
 * - history/gallery: entries for the canvas image picker's history tabs
 */
function useCanvasFeed(api: ImageGenApi, scope: ImageGenScope) {
  const [history, setHistory] = useState<HistoryEntryType[]>([])
  const [gallery, setGallery] = useState<HistoryEntryType[]>([])
  const [tasks, setTasks] = useState<GenerationTask[]>([])
  const tasksRef = useRef<GenerationTask[]>([])

  const refreshHistory = useCallback((): void => {
    void api.historyList().then(entries => { setHistory(entries) }).catch(() => { /* canvas picker remains usable */ })
  }, [api])

  const refreshGallery = useCallback((): void => {
    void api.galleryContents().then(contents => { setGallery(contents.entries) }).catch(() => { /* gallery optional */ })
  }, [api])

  useEffect(() => {
    // Initial load; the canvas remains fully usable while these calls settle.
    refreshHistory()
    refreshGallery()
    const onFocus = (): void => { refreshHistory(); refreshGallery() }
    window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener('focus', onFocus) }
  }, [refreshHistory, refreshGallery])

  useEffect(() => {
    let disposed = false
    let refreshing = false
    let initialized = false
    let lastHistoryRefresh = 0
    const refresh = (): void => {
      if (refreshing) return
      refreshing = true
      void (async () => {
        try {
          const summaries = await api.taskList()
          if (disposed) return
          const previous = tasksRef.current
          const previousById = new Map(previous.map(task => [task.id, task] as const))
          const restored: GenerationTask[] = []
          if (!initialized) {
            // First load after opening/refreshing the page: never hydrate every
            // historical task result (multiple base64 images each). Those old
            // tasks are already reflected in canvas nodes/assets; only tasks
            // that transition from running to done during this session need
            // their full result fetched below.
            initialized = true
            const initial = summaries as GenerationTask[]
            tasksRef.current = initial
            if (initial.length > 0) setTasks(initial)
            return
          }
          for (const summary of summaries) {
            if (summary.status === 'completed' || summary.status === 'failed' || summary.status === 'cancelled') {
              const held = previousById.get(summary.id)
              if (held !== undefined && held.result !== undefined) {
                restored.push({ ...held, ...summary } as GenerationTask)
                continue
              }
              // Hydrate only tasks that were active in an earlier poll of this
              // session (or newly appeared after mount). Old terminal summaries
              // loaded from the initial poll stay lightweight summaries.
              if (held !== undefined && held.status === summary.status) {
                restored.push(summary as GenerationTask)
                continue
              }
              try {
                const full = await api.taskGet(summary.id)
                restored.push(full)
              } catch {
                restored.push(summary as GenerationTask)
              }
            } else {
              restored.push(summary as GenerationTask)
            }
          }
          if (disposed) return
          const changed = restored.some(task => {
            const before = previousById.get(task.id)
            return before === undefined || before.status !== task.status
          })
          // Polling every 1.5s must not replace the tasks array with an equal
          // copy: that re-rendered the entire canvas workspace on every tick.
          const nextFeedChanged = restored.length !== previous.length || restored.some((task, index) => {
            const before = previous[index]
            return before === undefined || before.id !== task.id || before.status !== task.status
              || before.error !== task.error || (before.result === undefined && task.result !== undefined)
          })
          if (nextFeedChanged) {
            tasksRef.current = restored
            setTasks(restored)
          }
          const now = Date.now()
          if (changed && now - lastHistoryRefresh > 1200) {
            lastHistoryRefresh = now
            refreshHistory()
            refreshGallery()
          }
        } catch {
          // Keep the previous feed on transient errors; retry on next tick.
        } finally {
          refreshing = false
        }
      })()
    }
    refresh()
    const timer = window.setInterval(refresh, 1500)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [api, refreshHistory, refreshGallery, scope])

  return { history, gallery, tasks }
}

export function CanvasOnlyPanel(): React.JSX.Element {
  const runtime = getInfiniteCanvasRuntime()
  if (runtime === undefined) {
    return <div className={css.loading} role="status">{tt('canvas.loading')}</div>
  }
  return <CanvasRuntimeHost api={runtime.api} scope={runtime.scope} conversation={runtime.conversation} />
}

function CanvasRuntimeHost({ api, scope, conversation }: { api: ImageGenApi; scope: ImageGenScope; conversation: CanvasConversationBridge }): React.JSX.Element {
  useImageGenLanguageTick()
  const config = useConfig(scope)
  useSecretVersion(scope)
  const enabled = config?.enabled ?? true
  const modelOptions = useMemo(() => imageModelOptions(config), [config])
  const modelGroups = modelOptions.groups
  const defaultChannelId = modelOptions.defaultChannelId
  const defaultModel = modelOptions.defaultModel

  const [subscriptionStates, setSubscriptionStates] = useState<Record<SubscriptionProvider, SubscriptionChannelState>>(INITIAL_SUBSCRIPTION_STATES)
  const subscriptionChannelsKey = (config?.channels ?? [])
    .filter(channel => channel.auth === 'subscription' && channel.subscription !== undefined)
    .map(channel => `${channel.id}:${channel.subscription}`)
    .sort()
    .join('|')

  useEffect(() => {
    if (subscriptionChannelsKey === '') return
    let disposed = false
    const refresh = (): void => {
      void fetch(SUBSCRIPTION_API.status, { method: 'POST', cache: 'no-store' })
        .then(async response => await response.json() as { ok?: boolean; statuses?: Record<string, { state?: string }> })
        .then(body => {
          if (disposed || body.ok !== true || body.statuses === undefined) return
          setSubscriptionStates(current => {
            const next = { ...current }
            for (const provider of Object.keys(INITIAL_SUBSCRIPTION_STATES) as SubscriptionProvider[]) {
              const state = body.statuses?.[provider]?.state
              if (state === 'logged-in' || state === 'logged-out' || state === 'unknown') next[provider] = state
            }
            return next
          })
        })
        .catch(() => { /* status advisory only */ })
    }
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [subscriptionChannelsKey])

  const connectedChannelIds = useMemo(() => new Set(
    (config?.channels ?? [])
      .filter(channel => channel.auth === 'subscription' && channel.subscription !== undefined
        ? subscriptionStates[channel.subscription] !== 'logged-out'
        : channel.apiUrl.trim() !== '' && scope.getSecretSetSnapshot(`channelSecrets.${channel.id}`))
      .map(channel => channel.id),
  ), [config, scope, subscriptionStates])

  const legacyKeySet = scope.getSecretSetSnapshot('apiKey')
  const configured = (defaultChannelId !== undefined && config?.channels !== undefined && config.channels.length > 0
    ? (config.channels.find(channel => channel.id === defaultChannelId)?.apiUrl ?? '')
    : (config?.apiUrl ?? '')).trim() !== ''
  const connected = enabled && (config?.channels ?? []).length > 0
    ? connectedChannelIds.size > 0
    : enabled && configured && legacyKeySet

  const referenceLimitFor = useCallback((channelId: string, model: string): number => {
    const channel = (config?.channels ?? []).find(item => item.id === channelId)
    return channel === undefined ? EDIT_REFERENCE_LIMIT : upstreamEditReferenceLimit(model, channel)
  }, [config])

  const promptKeySet = scope.getSecretSetSnapshot('promptApiKey')
  const reusablePromptChannelIds = new Set(
    (config?.channels ?? [])
      .filter(channel => channel.auth !== 'subscription'
        && channel.apiUrlFull !== true
        && channel.apiUrl.trim() !== ''
        && scope.getSecretSetSnapshot(`channelSecrets.${channel.id}`))
      .map(channel => channel.id),
  )
  const chosenPromptChannelId = (config?.promptChannelId ?? '').trim()
  const chosenPromptChannel = chosenPromptChannelId === ''
    ? undefined
    : (config?.channels ?? []).find(channel => channel.id === chosenPromptChannelId)
  const chosenPromptChannelUsable = chosenPromptChannel === undefined
    ? false
    : chosenPromptChannel.auth !== 'subscription'
      && chosenPromptChannel.apiUrlFull !== true
      && chosenPromptChannel.apiUrl.trim() !== ''
      && scope.getSecretSetSnapshot(`channelSecrets.${chosenPromptChannel.id}`)
  const promptEndpointConfigured = (config?.promptApiUrl ?? '').trim() !== ''
    || (chosenPromptChannel === undefined ? reusablePromptChannelIds.size > 0 : chosenPromptChannelUsable)
  const promptKeyConfigured = promptKeySet
    || (chosenPromptChannel === undefined ? reusablePromptChannelIds.size > 0 : chosenPromptChannelUsable)
  const promptReady = enabled
    && (config?.promptModel ?? '').trim() !== ''
    && promptEndpointConfigured
    && promptKeyConfigured

  const feed = useCanvasFeed(api, scope)

  return (
    <div className={css.root} data-dsh-infinite-canvas-main="">
      <CanvasWorkspace
        api={api}
        conversation={conversation}
        modelGroups={modelGroups}
        defaultChannelId={defaultChannelId}
        defaultModel={defaultModel}
        connected={connected}
        connectedChannelIds={connectedChannelIds}
        referenceLimitFor={referenceLimitFor}
        promptReady={promptReady}
        history={feed.history}
        gallery={feed.gallery}
        tasks={feed.tasks}
        onOpenSettings={(kind) => { openImageGenConfig(kind === 'enhancement' ? 'prompt' : 'channels') }}
      />
    </div>
  )
}
