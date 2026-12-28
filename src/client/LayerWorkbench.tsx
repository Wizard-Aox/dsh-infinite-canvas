/**
 * Local layer workbench: stack images or text on an infinite workspace, then
 * move/scale/rotate every layer without calling a model. Legacy fixed bases are
 * promoted to the bottom editable image layer. The live canvas and PNG export
 * share one renderer. Saving stores the editable recipe in an independent
 * persisted instance and links synthesized image nodes to it; old version-1
 * poster recipes arrive here already upgraded.
 */
import {
  useEffect, useLayoutEffect, useRef, useState,
  type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Eye, EyeOff, Pencil, Plus, Trash2 } from 'lucide-react'
import type { WorkbenchDocument, WorkbenchImageLayer, WorkbenchLayer, WorkbenchTextLayer } from '../workbench.ts'
import {
  MAX_WORKBENCH_COORD, MAX_WORKBENCH_LAYER_SIDE, MAX_WORKBENCH_LAYERS, MAX_WORKBENCH_SIDE,
  appendWorkbenchImageAssets, createEmptyWorkbenchDocument, createWorkbenchDocumentForAsset, createWorkbenchTextLayer,
  isWorkbenchDocument, mergeWorkbenchDocuments, moveWorkbenchLayer, normalizeRotation, promoteWorkbenchBackground,
  summarizeWorkbenchInstance, workbenchContentBounds,
} from '../workbench.ts'
import {
  MAX_WORKBENCH_ZOOM, MIN_WORKBENCH_ZOOM, WORKBENCH_ZOOM_STEP, clampWorkbenchView, clampWorkbenchZoom, fitWorkbenchContent,
  fitWorkbenchPreview, panWorkbenchView, zoomWorkbenchView,
  type WorkbenchPoint, type WorkbenchView,
} from '../workbench-view.ts'
import type { CanvasAssetRef, WorkbenchInstanceDocument, WorkbenchInstanceSummary } from '../protocol.ts'
import { ImageGenApiError, type ImageGenApi } from './api.ts'
import { tt } from './helpers.ts'
import { ImageManager } from './ImageManager.tsx'
import { InstanceSwitcher } from './InstanceSwitcher.tsx'
import { readLocalImageForUpload, supportedLocalImageMime, type PreparedLocalImage } from './local-image-files.ts'
import { createWorkbenchTextMeasurer, loadWorkbenchImage, paintWorkbenchViewport, renderWorkbench } from './workbench-render.ts'
import css from './layer-workbench.module.css'

interface Props {
  /** Browser API used for instance persistence, uploads and the nested picker. */
  api: ImageGenApi
  /** Reopen this persisted instance when it still exists; otherwise fall back to the seed/latest. */
  instanceId?: string
  /** Selected picture seeded as the bottom editable layer; omitted for a blank transparent workbench. */
  asset?: CanvasAssetRef
  /** Extra library/canvas images selected with the base; appended in order. */
  initialAssets?: CanvasAssetRef[]
  /** Legacy node recipe imported into a brand-new instance on first open. */
  recipe?: WorkbenchDocument
  /**
   * Canvas image entry without an explicit "new instance" choice (node toolbar
   * / toolbox): if the source node has no linked instance yet, append its
   * images as layers to the most recently updated existing instance instead
   * of silently creating another one. Falls back to creating a new instance
   * only when none exists.
   */
  preferExistingInstance?: boolean
  /** Explicitly synthesize the current instance into a new canvas image node. */
  onSynthesize: (
    workbench: WorkbenchDocument,
    dataUrl: string,
    instance: WorkbenchInstanceDocument,
    output: { width: number; height: number },
  ) => Promise<void>
  /** Legacy recipe nodes are linked to their newly imported instance once. */
  onInstanceLinked?: (instanceId: string) => void
  onClose: () => void
}

type InstanceMeta = Omit<WorkbenchInstanceDocument, 'workbench'>
type SaveState = 'loading' | 'saved' | 'saving' | 'error'

const id = (): string => globalThis.crypto?.randomUUID?.() ?? `layer-${Date.now()}-${Math.random().toString(36).slice(2)}`
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
const clone = (document: WorkbenchDocument): WorkbenchDocument => JSON.parse(JSON.stringify(document)) as WorkbenchDocument
const messageOf = (caught: unknown): string => caught instanceof Error ? caught.message : String(caught)
const stripInstance = (instance: WorkbenchInstanceDocument): InstanceMeta => ({
  version: instance.version,
  id: instance.id,
  title: instance.title,
  revision: instance.revision,
  createdAt: instance.createdAt,
  updatedAt: instance.updatedAt,
})
const isInstanceConflict = (caught: unknown): boolean =>
  caught instanceof ImageGenApiError && (caught.code === 'workbench-instance-conflict' || caught.message.includes('其他窗口'))

/** Build the seed for a brand-new instance from a legacy recipe or selected assets. */
function seedWorkbench(input: Pick<Props, 'asset' | 'initialAssets' | 'recipe'>): WorkbenchDocument | undefined {
  const { asset, initialAssets = [], recipe } = input
  const hasRecipe = recipe !== undefined && isWorkbenchDocument(recipe)
  if (!hasRecipe && asset === undefined && initialAssets.length === 0) return undefined
  const fresh = hasRecipe
    ? promoteWorkbenchBackground(clone(recipe))
    : asset === undefined ? createEmptyWorkbenchDocument() : createWorkbenchDocumentForAsset(asset)
  if (initialAssets.length === 0) return fresh
  return appendWorkbenchImageAssets(fresh, initialAssets.map(nextAsset => ({
    id: id(),
    asset: nextAsset,
    name: nextAsset.name,
  }))).document
}

/** Pixel height of the unrotated text handle, matching the renderer's line box. */
function textHandleHeight(layer: WorkbenchTextLayer): number {
  const lines = Math.max(1, layer.text.split('\n').length)
  return Math.max(layer.fontSize * 1.25, layer.fontSize * 1.25 * lines)
}

export function LayerWorkbench({ api, instanceId, asset, initialAssets = [], recipe, preferExistingInstance = false, onSynthesize, onInstanceLinked, onClose }: Props): React.JSX.Element {
  // Rendering stays safe while the instance list/first document loads: the
  // placeholder document is never shown and never persisted.
  const [document, setDocument] = useState<WorkbenchDocument>(() => createEmptyWorkbenchDocument())
  const [instances, setInstances] = useState<WorkbenchInstanceSummary[]>([])
  const [meta, setMeta] = useState<InstanceMeta | null>(null)
  const [saveState, setSaveState] = useState<SaveState>('loading')
  const [renamingTitle, setRenamingTitle] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draggingLayerId, setDraggingLayerId] = useState<string | null>(null)
  const [layerDropTarget, setLayerDropTarget] = useState<{ id: string; placement: 'above' | 'below' } | null>(null)
  /** Inline layer-name editing (double-click label or context-menu rename). */
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null)
  const [layerNameDraft, setLayerNameDraft] = useState('')
  /** Right-click menu anchored in viewport coordinates (fixed, never clipped by the list). */
  const [layerMenu, setLayerMenu] = useState<{ layerId: string; x: number; y: number } | null>(null)
  const [lockAspect, setLockAspect] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  /** Nested gallery picker. Local files enter through its 上传图片 tab too. */
  const [pickerOpen, setPickerOpen] = useState(false)
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 })
  /** null follows fit-to-viewport; the first zoom or pan stores actual pixels. */
  const [viewState, setViewState] = useState<WorkbenchView | null>(null)
  const [panMode, setPanMode] = useState(false)
  const [panning, setPanning] = useState(false)
  const [dropActive, setDropActive] = useState(false)
  const [, refreshHistory] = useState(0)
  const history = useRef<WorkbenchDocument[]>([])
  const future = useRef<WorkbenchDocument[]>([])
  const current = useRef(document)
  current.current = document
  const metaRef = useRef<InstanceMeta | null>(null)
  metaRef.current = meta
  /** Last server-acknowledged instance (three-way merge base for conflicts). */
  const baseInstanceRef = useRef<WorkbenchInstanceDocument | null>(null)
  /** JSON key of the last acknowledged title+workbench; autosave compares against it. */
  const syncedRef = useRef('')
  /** Pause autosave while deleting/switching instances without racing old edits. */
  const suspendAutosaveRef = useRef(false)
  /** Single in-flight save promise so debounce, flush and switch never race each other. */
  const inFlightSaveRef = useRef<{ id: string; promise: Promise<void> } | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const pickerHostRef = useRef<HTMLDivElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  /** Tracks the active inline rename synchronously so blur after Escape cannot commit. */
  const editingLayerRef = useRef<string | null>(null)
  const images = useRef(new Map<string, HTMLImageElement>())
  const drag = useRef<{ pointerId: number; id: string; clientX: number; clientY: number; x: number; y: number; snapshot: WorkbenchDocument } | null>(null)
  /** Snapshot captured on slider pointerdown so one drag creates one undo step. */
  const rangeDragRef = useRef<WorkbenchDocument | null>(null)
  const panDrag = useRef<{ pointerId: number; clientX: number; clientY: number; view: WorkbenchView } | null>(null)
  /** dragenter/leave fire for every child crossed; count to avoid flicker. */
  const fileDragDepth = useRef(0)
  const mounted = useRef(true)
  const selected = document.layers.find(layer => layer.id === selectedId)
  /** The loading branch has no preview viewport; layout/wheel effects must
   *  re-run once the real workbench surface mounts. */
  const hasInstance = meta !== null

  const fittedPreview = fitWorkbenchPreview(document.width, document.height, viewportSize.width, viewportSize.height)
  const autoView: WorkbenchView = { zoom: fittedPreview.scale > 0 ? fittedPreview.scale : MIN_WORKBENCH_ZOOM, panX: 0, panY: 0 }
  // The workbench preview is an infinite workspace: pan is intentionally not
  // clamped to the original base frame. Zoom still has the safe 1%–800% range.
  const view = clampWorkbenchView(viewState ?? autoView, document.width, document.height, viewportSize.width, viewportSize.height, false)
  const viewRef = useRef(view)
  viewRef.current = view

  const changed = (next: WorkbenchDocument): void => {
    current.current = next
    setDocument(next)
  }
  const commit = (next: WorkbenchDocument): void => {
    history.current = [...history.current.slice(-39), clone(current.current)]
    future.current = []
    changed(next)
  }
  /**
   * Apply one layer edit. Transient slider drags update the live document on
   * every tick without flooding undo history; finishRangeDrag records one
   * snapshot for the whole gesture. Number fields/keyboard steps still commit
   * one undo entry per change.
   */
  const applyLayerPatch = (layer: WorkbenchLayer, fromSlider = false): void => {
    const next: WorkbenchDocument = {
      ...current.current,
      layers: current.current.layers.map(item => item.id === layer.id ? layer : item),
    }
    if (fromSlider && rangeDragRef.current !== null) changed(next)
    else commit(next)
  }
  const patch = (layer: WorkbenchLayer): void => applyLayerPatch(layer)
  const undo = (): void => {
    const previous = history.current.pop()
    if (previous === undefined) return
    future.current.push(clone(current.current))
    changed(previous)
    refreshHistory(value => value + 1)
  }
  const redo = (): void => {
    const next = future.current.pop()
    if (next === undefined) return
    history.current.push(clone(current.current))
    changed(next)
    refreshHistory(value => value + 1)
  }
  /** Adopt one server instance as the active local document. `localDocument`
   *  is used when extra selected assets were appended on the way in; the
   *  original server copy stays the merge base and autosave persists the delta. */
  const applyLoadedInstance = (instance: WorkbenchInstanceDocument, localDocument?: WorkbenchDocument, selectId?: string): void => {
    const base = promoteWorkbenchBackground(clone(instance.workbench))
    const local = promoteWorkbenchBackground(localDocument === undefined ? clone(base) : clone(localDocument))
    baseInstanceRef.current = { ...instance, workbench: base }
    syncedRef.current = JSON.stringify({ title: instance.title, workbench: base })
    const nextMeta = stripInstance(instance)
    metaRef.current = nextMeta
    current.current = local
    setMeta(nextMeta)
    setDocument(local)
    setSelectedId(selectId ?? null)
    setDraggingLayerId(null)
    setLayerDropTarget(null)
    editingLayerRef.current = null
    setEditingLayerId(null)
    setLayerNameDraft('')
    setLayerMenu(null)
    setViewState(null)
    setPanMode(false)
    setPanning(false)
    rangeDragRef.current = null
    setRenamingTitle(false)
    setError('')
    history.current = []
    future.current = []
    refreshHistory(value => value + 1)
    setSaveState(JSON.stringify({ title: nextMeta.title, workbench: local }) === syncedRef.current ? 'saved' : 'saving')
  }

  /** Save one snapshot, rebasing through a three-way merge whenever another
   *  window/external append advanced the instance revision first. */
  const saveSnapshot = async (metaSnapshot: InstanceMeta, documentSnapshot: WorkbenchDocument): Promise<WorkbenchInstanceDocument> => {
    let base = baseInstanceRef.current?.id === metaSnapshot.id ? baseInstanceRef.current : null
    let candidate: WorkbenchInstanceDocument = { ...metaSnapshot, workbench: documentSnapshot }
    let expected = metaSnapshot.revision
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        return await api.instanceSave(candidate, expected)
      } catch (caught) {
        if (!isInstanceConflict(caught) || attempt === 5) throw caught
        const server = await api.instanceRead(metaSnapshot.id)
        const merged = mergeWorkbenchDocuments(base?.workbench ?? server.workbench, candidate.workbench, server.workbench)
        const mergedTitle = base !== null && candidate.title !== base.title ? candidate.title : server.title
        candidate = { ...server, title: mergedTitle, workbench: merged }
        expected = server.revision
        base = server
      }
    }
    throw new Error('实例保存失败')
  }

  /** Fold a server acknowledgement into local state while retaining edits that
   *  landed while the request was in flight (merged onto the saved document). */
  const applySavedInstance = (saved: WorkbenchInstanceDocument, snapshotMeta: InstanceMeta, snapshotDocument: WorkbenchDocument): void => {
    const currentMeta = metaRef.current
    if (currentMeta === null || currentMeta.id !== saved.id) return
    baseInstanceRef.current = saved
    syncedRef.current = JSON.stringify({ title: saved.title, workbench: saved.workbench })
    const localDocument = current.current
    const newerEdits = currentMeta.title !== snapshotMeta.title || JSON.stringify(localDocument) !== JSON.stringify(snapshotDocument)
    const nextDocument = newerEdits
      ? mergeWorkbenchDocuments(snapshotDocument, localDocument, saved.workbench)
      : clone(saved.workbench)
    const nextTitle = newerEdits && currentMeta.title !== snapshotMeta.title ? currentMeta.title : saved.title
    const nextMeta: InstanceMeta = {
      ...currentMeta,
      title: nextTitle,
      revision: saved.revision,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    }
    metaRef.current = nextMeta
    current.current = nextDocument
    setMeta(nextMeta)
    setDocument(nextDocument)
    setInstances(previous => {
      const favorite = previous.find(item => item.id === saved.id)?.favorite === true
      return [summarizeWorkbenchInstance(saved, favorite), ...previous.filter(item => item.id !== saved.id)]
    })
    const key = JSON.stringify({ title: nextTitle, workbench: nextDocument })
    setSaveState(key === syncedRef.current ? 'saved' : 'saving')
  }

  /**
   * Persist the current local instance now. Calls are serialized through one
   * in-flight promise and loop until no newer local edits remain, so debounced
   * autosave, closing, instance switching and explicit synthesis all share the
   * same ordered save pipeline.
   */
  const saveLatest = async (): Promise<void> => {
    for (;;) {
      const inFlight = inFlightSaveRef.current
      if (inFlight !== null) {
        await inFlight.promise.catch(() => undefined)
        continue
      }
      const latestMeta = metaRef.current
      if (latestMeta === null || suspendAutosaveRef.current) return
      const latestDocument = current.current
      if (JSON.stringify({ title: latestMeta.title, workbench: latestDocument }) === syncedRef.current) {
        if (!suspendAutosaveRef.current) setSaveState('saved')
        return
      }
      setSaveState('saving')
      const saveMeta: InstanceMeta = { ...latestMeta }
      const saveDocument = clone(latestDocument)
      let promise: Promise<void>
      promise = (async () => {
        try {
          const saved = await saveSnapshot(saveMeta, saveDocument)
          if (!mounted.current) {
            // The modal closed while the request was in flight. Keep the
            // acknowledged snapshot in refs so the unmount fallback does not
            // send the same content a second time.
            baseInstanceRef.current = saved
            syncedRef.current = JSON.stringify({ title: saved.title, workbench: saved.workbench })
            return
          }
          applySavedInstance(saved, saveMeta, saveDocument)
        } catch (caught) {
          if (mounted.current && metaRef.current?.id === saveMeta.id) {
            setError(messageOf(caught))
            setSaveState('error')
          }
          throw caught
        }
      })()
      inFlightSaveRef.current = { id: saveMeta.id, promise }
      try {
        await promise
      } finally {
        if (inFlightSaveRef.current?.promise === promise) inFlightSaveRef.current = null
      }
      if (!mounted.current || suspendAutosaveRef.current) return
      // Loop once more: if an edit landed during the request the next iteration
      // saves that newer snapshot against the freshly acknowledged revision.
    }
  }

  /**
   * Leaving never shows a discard confirmation. Pending local edits are sent
   * immediately and the modal closes without waiting; the save promise keeps
   * running after unmount so the instance still lands on disk.
   */
  const close = (): void => {
    if (busy) return
    if (metaRef.current !== null) void saveLatest().catch(() => undefined)
    onClose()
  }

  const changeTitle = (title: string): void => {
    setMeta(previous => {
      if (previous === null) return previous
      const next = { ...previous, title }
      metaRef.current = next
      return next
    })
  }

  const switchInstance = async (nextId: string): Promise<void> => {
    if (busy || metaRef.current?.id === nextId) return
    setBusy(true)
    setError('')
    try {
      await saveLatest()
      const [list, next] = await Promise.all([api.instanceList(), api.instanceRead(nextId)])
      if (!mounted.current) return
      setInstances(list)
      applyLoadedInstance(next)
    } catch (caught) {
      if (mounted.current) setError(messageOf(caught))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const createInstance = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await saveLatest()
      const created = await api.instanceCreate(tt('workbench.instance.untitled'))
      if (!mounted.current) return
      const list = await api.instanceList()
      if (!mounted.current) return
      setInstances(list)
      applyLoadedInstance(created)
    } catch (caught) {
      if (mounted.current) setError(messageOf(caught))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const removeInstance = async (removeId: string): Promise<void> => {
    if (busy) return
    const isCurrent = metaRef.current?.id === removeId
    setBusy(true)
    setError('')
    try {
      if (isCurrent) {
        // Stop scheduling saves for the document that is about to disappear;
        // let an already-sent request settle before deleting its page so it
        // cannot race the removal.
        suspendAutosaveRef.current = true
        const inFlight = inFlightSaveRef.current
        if (inFlight?.id === removeId) await inFlight.promise.catch(() => undefined)
      }
      const remaining = await api.instanceRemove(removeId)
      if (!mounted.current) return
      if (!isCurrent) {
        setInstances(remaining)
        return
      }
      const first = remaining[0]
      const next = first === undefined
        ? await api.instanceCreate(tt('workbench.instance.untitled'))
        : await api.instanceRead(first.id)
      if (!mounted.current) return
      const list = await api.instanceList()
      if (!mounted.current) return
      setInstances(list)
      applyLoadedInstance(next)
    } catch (caught) {
      if (mounted.current) setError(messageOf(caught))
    } finally {
      suspendAutosaveRef.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const toggleFavorite = async (targetId: string, favorite: boolean): Promise<void> => {
    try {
      const list = await api.instanceFavorite(targetId, favorite)
      if (mounted.current) setInstances(list)
    } catch (caught) {
      if (mounted.current) setError(messageOf(caught))
    }
  }

  useEffect(() => {
    mounted.current = true
    const previous = globalThis.document.activeElement as HTMLElement | null
    dialogRef.current?.focus()
    return () => {
      mounted.current = false
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  // Once per modal mount: reopen the linked instance, import a legacy recipe /
  // selected assets as a brand-new instance, or resume the most recent one.
  useEffect(() => {
    let disposed = false
    const initialize = async (): Promise<void> => {
      try {
        let list = await api.instanceList()
        if (disposed) return
        let opened: WorkbenchInstanceDocument | undefined
        let localDocument: WorkbenchDocument | undefined
        let initialSelectionId: string | undefined
        const appendAssets = (baseDocument: WorkbenchDocument, assets: CanvasAssetRef[]): WorkbenchDocument => {
          if (assets.length === 0) return baseDocument
          const result = appendWorkbenchImageAssets(baseDocument, assets.map(nextAsset => ({
            id: id(),
            asset: nextAsset,
            name: nextAsset.name,
          })))
          // Select the last newly appended (topmost) layer so its label and
          // transform box are immediately visible after the workbench opens.
          if (result.addedIds.length > 0) initialSelectionId = result.addedIds[result.addedIds.length - 1]
          return result.document
        }
        const addSelectedExtras = (baseDocument: WorkbenchDocument): WorkbenchDocument => appendAssets(baseDocument, initialAssets)
        const incomingAssets = asset === undefined ? initialAssets : [asset, ...initialAssets]
        if (instanceId !== undefined) {
          try {
            const existing = await api.instanceRead(instanceId)
            if (disposed) return
            opened = existing
            if (initialAssets.length > 0) localDocument = addSelectedExtras(existing.workbench)
          } catch {
            // The linked instance may have been deleted in another window; the
            // legacy recipe / latest-instance fallback below is the recovery.
          }
        }
        if (opened === undefined && preferExistingInstance && recipe === undefined) {
          // A plain canvas picture opened through the node toolbar / toolbox is
          // an addition, not an implicit "new instance" command. Append it as
          // an editable layer to the most recent existing instance first.
          const latest = [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0]
          if (latest !== undefined) {
            try {
              const existing = await api.instanceRead(latest.id)
              if (disposed) return
              opened = existing
              localDocument = appendAssets(existing.workbench, incomingAssets)
              onInstanceLinked?.(existing.id)
            } catch {
              // The latest instance vanished between list and read; the seed
              // path below can still create a fresh instance with the picture.
            }
          }
        }
        if (opened === undefined) {
          const seed = seedWorkbench({ asset, initialAssets, recipe })
          if (seed !== undefined) {
            const seededSelectionId = asset !== undefined || initialAssets.length > 0
              ? seed.layers[seed.layers.length - 1]?.id
              : undefined
            const created = await api.instanceCreate(tt('workbench.instance.untitled'), seed)
            if (disposed) return
            opened = created
            initialSelectionId = seededSelectionId
            list = [summarizeWorkbenchInstance(created), ...list.filter(item => item.id !== created.id)]
            // Legacy recipes (and a node whose linked instance disappeared)
            // get linked to the newly imported instance. Fresh "new instance"
            // targets are ignored by CanvasWorkspace's callback.
            onInstanceLinked?.(created.id)
          }
        }
        if (opened === undefined) {
          const latest = [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0]
          if (latest !== undefined) {
            opened = await api.instanceRead(latest.id)
            if (disposed) return
            if (initialAssets.length > 0) localDocument = addSelectedExtras(opened.workbench)
          }
        }
        if (opened === undefined) {
          const created = await api.instanceCreate(tt('workbench.instance.untitled'))
          if (disposed) return
          opened = created
          list = [summarizeWorkbenchInstance(created), ...list.filter(item => item.id !== created.id)]
        }
        if (disposed) return
        setInstances(list)
        applyLoadedInstance(opened, localDocument, initialSelectionId)
      } catch (caught) {
        if (!disposed) {
          setError(messageOf(caught))
          setSaveState('error')
        }
      }
    }
    void initialize()
    return () => { disposed = true }
    // Props are captured for this modal's lifetime: CanvasWorkspace remounts it
    // with a new key whenever the opening target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])

  useEffect(() => {
    if (editingLayerId === null) return
    const input = renameInputRef.current
    if (input === null) return
    input.focus()
    input.select()
  }, [editingLayerId])

  useEffect(() => {
    if (layerMenu === null) return
    const close = (): void => setLayerMenu(null)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [layerMenu])

  // Debounced autosave (~650ms). saveState deliberately stays out of the deps:
  // a failed save is retried when the user next edits, not in a hot error loop.
  useEffect(() => {
    if (meta === null || suspendAutosaveRef.current) return
    const key = JSON.stringify({ title: meta.title, workbench: document })
    if (key === syncedRef.current) return
    setSaveState('saving')
    const timer = window.setTimeout(() => { void saveLatest().catch(() => undefined) }, 650)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, document, meta])

  // Unmount fallback (e.g. the parent workspace closed or switched away):
  // flush any pending edit that has not reached the autosave timer yet. The
  // request continues in the background without touching unmounted React state.
  useEffect(() => () => {
    if (metaRef.current === null || suspendAutosaveRef.current) return
    const pendingMeta = metaRef.current
    const pendingDocument = clone(current.current)
    if (JSON.stringify({ title: pendingMeta.title, workbench: pendingDocument }) === syncedRef.current) return
    void (async () => {
      const inFlight = inFlightSaveRef.current
      if (inFlight !== null) await inFlight.promise.catch(() => undefined)
      const latestMeta = metaRef.current
      if (latestMeta === null) return
      const latestDocument = clone(current.current)
      if (JSON.stringify({ title: latestMeta.title, workbench: latestDocument }) === syncedRef.current) return
      await saveSnapshot(latestMeta, latestDocument)
    })().catch(() => undefined)
    // Mount-only cleanup uses refs so it always sees the latest local snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    // Keep modal focus inside the topmost surface: picker when open, workbench otherwise.
    if (pickerOpen) {
      fileDragDepth.current = 0
      setDropActive(false)
    }
    if (pickerOpen) pickerHostRef.current?.querySelector<HTMLElement>('button')?.focus()
    else dialogRef.current?.focus()
  }, [hasInstance, pickerOpen])

  const assetKey = [...(document.background === undefined ? [] : [document.background]), ...document.layers.flatMap(layer => layer.type === 'image' ? [layer.asset] : [])].map(item => item.assetId).join('|')
  useEffect(() => {
    let disposed = false
    setReady(false)
    setError('')
    const assets = [...(document.background === undefined ? [] : [document.background]), ...document.layers.flatMap(layer => layer.type === 'image' ? [layer.asset] : [])]
    void Promise.all([...new Map(assets.map(item => [item.assetId, item])).values()].map(async item => {
      if (!images.current.has(item.assetId)) images.current.set(item.assetId, await loadWorkbenchImage(item))
    })).then(async () => {
      await globalThis.document.fonts?.ready
      if (!disposed) setReady(true)
    }).catch(caught => {
      if (!disposed) setError(String(caught instanceof Error ? caught.message : caught))
    })
    return () => { disposed = true }
  }, [assetKey])

  useEffect(() => {
    if (!ready || canvasRef.current === null || viewportSize.width <= 0 || viewportSize.height <= 0) return
    const referenced = [...(document.background === undefined ? [] : [document.background]), ...document.layers.flatMap(layer => layer.type === 'image' ? [layer.asset] : [])]
    // A newly appended gallery layer is preloaded before commit. This guard also
    // covers React effect ordering during assetKey-driven reloads: never paint
    // a half-loaded frame or leave a stale "not loaded" error behind.
    if (referenced.some(item => !images.current.has(item.assetId))) return
    try {
      paintWorkbenchViewport(canvasRef.current, document, images.current, {
        width: viewportSize.width,
        height: viewportSize.height,
        zoom: view.zoom,
        panX: view.panX,
        panY: view.panY,
      })
      setError('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [document, ready, viewportSize.width, viewportSize.height, view.zoom, view.panX, view.panY])

  // Preview zoom is independent of artwork dimensions. Observe the available
  // viewport so fit mode follows dialog resizes and pan bounds stay accurate.
  useLayoutEffect(() => {
    const host = viewportRef.current
    if (host === null) return
    const measure = (): void => {
      const rect = host.getBoundingClientRect()
      setViewportSize(previous => Math.abs(previous.width - rect.width) < 0.5 && Math.abs(previous.height - rect.height) < 0.5
        ? previous
        : { width: rect.width, height: rect.height })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
    // The loading surface does not render .viewport yet: re-run when the
    // persisted instance arrives so the preview can measure and fit.
  }, [hasInstance])

  // Native non-passive wheel listener: Ctrl/trackpad pinch zooms at the cursor
  // and plain mouse wheel zooms too, without scrolling or zooming the canvas
  // workspace underneath the modal.
  useEffect(() => {
    const host = viewportRef.current
    if (host === null) return
    const onWheel = (event: WheelEvent): void => {
      if (pickerOpen) return
      event.preventDefault()
      event.stopPropagation()
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const currentView = viewRef.current
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1
      const delta = event.deltaY * unit
      const rawZoom = currentView.zoom * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0015))
      const nextZoom = clampWorkbenchZoom(Number.isFinite(rawZoom) ? rawZoom : delta < 0 ? MAX_WORKBENCH_ZOOM : MIN_WORKBENCH_ZOOM)
      if (Math.abs(nextZoom - currentView.zoom) < 1e-6) return
      const pointer: WorkbenchPoint = {
        x: event.clientX - (rect.left + rect.width / 2),
        y: event.clientY - (rect.top + rect.height / 2),
      }
      setViewState(zoomWorkbenchView(
        currentView, nextZoom, pointer,
        current.current.width, current.current.height, rect.width, rect.height, false,
      ))
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [hasInstance, pickerOpen])

  const layerLabel = (layer: WorkbenchLayer): string => {
    const explicit = layer.name?.trim() ?? ''
    if (explicit !== '') return explicit
    if (layer.type === 'text') return layer.text.slice(0, 40) || tt('poster.addText')
    return tt('poster.logo')
  }

  const addText = (): void => {
    if (document.layers.length >= MAX_WORKBENCH_LAYERS) return
    const layer = createWorkbenchTextLayer({ id: id(), text: tt('poster.sampleText'), canvasWidth: document.width, canvasHeight: document.height })
    commit({ ...document, layers: [...document.layers, layer] })
    setSelectedId(layer.id)
  }

  /**
   * Decode immutable canvas assets, then append them in order as one undoable
   * history step. Used by both the gallery picker and OS file drag-and-drop;
   * callers own busy/error/picker state.
   */
  const appendLoadedAssets = async (assets: CanvasAssetRef[]): Promise<void> => {
    await Promise.all(assets.map(async nextAsset => {
      if (!images.current.has(nextAsset.assetId)) images.current.set(nextAsset.assetId, await loadWorkbenchImage(nextAsset))
    }))
    if (!mounted.current) return
    const result = appendWorkbenchImageAssets(current.current, assets.map(nextAsset => ({
      id: id(),
      asset: nextAsset,
      name: nextAsset.name,
    })))
    if (result.addedIds.length === 0) {
      setError(tt('workbench.layerLimit', { max: MAX_WORKBENCH_LAYERS }))
      return
    }
    commit(result.document)
    setSelectedId(result.addedIds[result.addedIds.length - 1]!)
  }

  const addImageAssets = async (assets: CanvasAssetRef[]): Promise<void> => {
    if (!mounted.current || busy || assets.length === 0) {
      if (mounted.current) setPickerOpen(false)
      return
    }
    setBusy(true)
    setError('')
    try {
      await appendLoadedAssets(assets)
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mounted.current) {
        setBusy(false)
        setPickerOpen(false)
      }
    }
  }

  /**
   * Files dropped from Explorer/Finder are read and decoded locally, uploaded
   * as immutable canvas asset copies, then appended in drop order. The batch
   * is validated before any upload so unsupported/over-limit drops add nothing.
   */
  const addDroppedFiles = async (files: File[]): Promise<void> => {
    if (!mounted.current || busy || pickerOpen || files.length === 0) return
    const supported = files.filter(file => supportedLocalImageMime(file) !== undefined)
    if (supported.length !== files.length || supported.length === 0) {
      setError(tt('workbench.dropUnsupported'))
      return
    }
    const room = Math.max(0, MAX_WORKBENCH_LAYERS - current.current.layers.length)
    if (supported.length > room) {
      setError(room === 0
        ? tt('workbench.layerLimit', { max: MAX_WORKBENCH_LAYERS })
        : tt('workbench.dropTooMany', { count: room, max: MAX_WORKBENCH_LAYERS }))
      return
    }
    setBusy(true)
    setError('')
    try {
      const assets: CanvasAssetRef[] = []
      for (const file of supported) {
        let prepared: PreparedLocalImage
        try {
          prepared = await readLocalImageForUpload(file)
        } catch {
          if (mounted.current) setError(tt('workbench.dropReadFailed', { name: file.name }))
          return
        }
        if (!mounted.current) return
        const uploaded = await api.canvasUpload(prepared.dataUrl, prepared.width, prepared.height, {
          origin: 'upload',
          originId: prepared.name || 'dropped-image',
        })
        assets.push(prepared.name === '' ? uploaded : { ...uploaded, name: prepared.name })
      }
      if (!mounted.current) return
      await appendLoadedAssets(assets)
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const output = async (save: boolean): Promise<void> => {
    if (busy || !ready || metaRef.current === null) return
    setBusy(true)
    setError('')
    try {
      if (save) {
        // Synthesis is explicit, so flush any pending debounce first and attach
        // the exact persisted instance id + recipe to the new canvas image node.
        await saveLatest()
        const latestMeta = metaRef.current
        if (latestMeta === null) throw new Error(tt('workbench.instance.loadFailed'))
        // Re-read after the flush: a conflict merge may have pulled in layers
        // appended from the main canvas while this workbench was open.
        const snapshot = clone(current.current)
        const canvas = await renderWorkbench(snapshot)
        const instance: WorkbenchInstanceDocument = { ...latestMeta, workbench: snapshot }
        await onSynthesize(snapshot, canvas.toDataURL('image/png'), instance, { width: canvas.width, height: canvas.height })
        if (mounted.current) onClose()
      } else {
        const snapshot = clone(current.current)
        const canvas = await renderWorkbench(snapshot)
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(value => value === null ? reject(new Error(tt('poster.exportFailed'))) : resolve(value), 'image/png')
        })
        const url = URL.createObjectURL(blob)
        const anchor = globalThis.document.createElement('a')
        anchor.href = url
        anchor.download = `layer-workbench-${Date.now()}.png`
        globalThis.document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const isFileDrag = (event: ReactDragEvent): boolean => Array.from(event.dataTransfer.types ?? []).includes('Files')
  const resetFileDrag = (): void => {
    fileDragDepth.current = 0
    setDropActive(false)
  }
  const handleDragEnter = (event: ReactDragEvent<HTMLDivElement>): void => {
    // React bubbles portal events through the workspace underneath. Always
    // consume drag events here so a drop only targets this workbench.
    event.stopPropagation()
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (pickerOpen || busy) return
    fileDragDepth.current += 1
    setDropActive(true)
  }
  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    if (!isFileDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = pickerOpen || busy ? 'none' : 'copy'
  }
  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    if (fileDragDepth.current <= 0) return
    fileDragDepth.current -= 1
    if (fileDragDepth.current === 0) setDropActive(false)
  }
  const handleDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    if (!isFileDrag(event)) return
    event.preventDefault()
    resetFileDrag()
    if (pickerOpen || busy) return
    const files = [...(event.dataTransfer.files ?? [])]
    if (files.length > 0) void addDroppedFiles(files)
  }

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, layer: WorkbenchLayer): void => {
    if (event.button !== 0 || busy || panMode) return
    event.preventDefault()
    event.stopPropagation()
    setSelectedId(layer.id)
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointerId: event.pointerId, id: layer.id, clientX: event.clientX, clientY: event.clientY, x: layer.x, y: layer.y, snapshot: clone(document) }
  }
  const finishDrag = (): void => {
    const state = drag.current
    if (state === null) return
    if (JSON.stringify(current.current) !== JSON.stringify(state.snapshot)) {
      history.current = [...history.current.slice(-39), state.snapshot]
      future.current = []
      refreshHistory(value => value + 1)
    }
    drag.current = null
  }
  const move = (event: ReactPointerEvent): void => {
    const state = drag.current
    if (state === null || state.pointerId !== event.pointerId) return
    const zoom = viewRef.current.zoom
    if (!Number.isFinite(zoom) || zoom <= 0) return
    const latest = current.current
    // The world layer is scaled by view.zoom; convert pointer CSS pixels back
    // to world pixels so drags stay 1:1 at every zoom level.
    const x = clamp(Math.round(state.x + (event.clientX - state.clientX) / zoom), -MAX_WORKBENCH_COORD, MAX_WORKBENCH_COORD)
    const y = clamp(Math.round(state.y + (event.clientY - state.clientY) / zoom), -MAX_WORKBENCH_COORD, MAX_WORKBENCH_COORD)
    changed({ ...latest, layers: latest.layers.map(layer => layer.id === state.id ? { ...layer, x, y } : layer) })
  }

  const changeZoom = (nextZoom: number, pointer: WorkbenchPoint | null = null): void => {
    setViewState(zoomWorkbenchView(
      viewRef.current, nextZoom, pointer,
      document.width, document.height, viewportSize.width, viewportSize.height, false,
    ))
  }
  const zoomBy = (factor: number): void => {
    changeZoom(clampWorkbenchZoom(viewRef.current.zoom * factor))
  }
  /** Fit the full visible composition (base frame + all visible layers). */
  const fitContentView = (): void => {
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return
    const latest = current.current
    const bounds = workbenchContentBounds(latest, createWorkbenchTextMeasurer())
    setViewState(fitWorkbenchContent(bounds, latest.width, latest.height, viewportSize.width, viewportSize.height))
    panDrag.current = null
    setPanning(false)
  }
  const startPan = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (pickerOpen || busy || event.button === 2) return
    const onDirectSurface = event.target === event.currentTarget || event.target === canvasRef.current
    const wantsPan = event.button === 1 || (event.button === 0 && (panMode || onDirectSurface))
    if (!wantsPan) return
    // Infinite workspace: panning is always allowed, even when the original
    // base frame is smaller than the viewport.
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    panDrag.current = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, view }
    setPanning(true)
  }
  const movePan = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const state = panDrag.current
    if (state === null || state.pointerId !== event.pointerId) return
    event.preventDefault()
    setViewState(panWorkbenchView(
      state.view, event.clientX - state.clientX, event.clientY - state.clientY,
      document.width, document.height, viewportSize.width, viewportSize.height, false,
    ))
  }
  const finishPan = (): void => {
    if (panDrag.current === null) return
    panDrag.current = null
    setPanning(false)
  }

  const numberField = (label: string, value: number, min: number, max: number, change: (value: number) => void, step = 1): React.JSX.Element =>
    <label>{label}<input aria-label={label} type="number" step={step} min={min} max={max} value={value} onChange={event => {
      const next = event.currentTarget.valueAsNumber
      if (Number.isFinite(next)) change(clamp(Math.round(next), min, max))
    }} /></label>

  /** End a range gesture and record the pre-drag document as one undo step. */
  const finishRangeDrag = (): void => {
    const snapshot = rangeDragRef.current
    rangeDragRef.current = null
    if (snapshot === null) return
    if (JSON.stringify(current.current) !== JSON.stringify(snapshot)) {
      history.current = [...history.current.slice(-39), snapshot]
      future.current = []
      refreshHistory(value => value + 1)
    }
  }

  /** Numeric field + linked range slider for one layer dimension. */
  const sizeField = (
    label: string,
    value: number,
    max: number,
    sliderMax: number,
    change: (value: number, fromSlider: boolean) => void,
  ): React.JSX.Element => {
    const upper = clamp(Math.max(sliderMax, value), 1, max)
    return <label>{label}
      <input aria-label={label} type="number" step={1} min={1} max={max} value={value} onChange={event => {
        const next = event.currentTarget.valueAsNumber
        if (Number.isFinite(next)) change(clamp(Math.round(next), 1, max), false)
      }} />
      <input
        className={css.sizeSlider}
        aria-label={tt('workbench.sizeSlider', { label })}
        type="range"
        min={1}
        max={upper}
        step={1}
        value={clamp(value, 1, upper)}
        onPointerDown={event => {
          if (event.button !== 0) return
          rangeDragRef.current = clone(current.current)
        }}
        onChange={event => {
          const next = event.currentTarget.valueAsNumber
          if (Number.isFinite(next)) change(clamp(Math.round(next), 1, max), true)
        }}
        onPointerUp={finishRangeDrag}
        onPointerCancel={finishRangeDrag}
        onLostPointerCapture={finishRangeDrag}
        onBlur={finishRangeDrag}
      />
    </label>
  }

  const changeImageWidth = (layer: WorkbenchImageLayer, value: number, fromSlider = false): void => {
    const ratio = layer.width > 0 ? layer.height / layer.width : 1
    applyLayerPatch({
      ...layer,
      width: value,
      height: lockAspect ? clamp(Math.round(value * ratio), 1, MAX_WORKBENCH_LAYER_SIDE) : layer.height,
    }, fromSlider)
  }
  const changeImageHeight = (layer: WorkbenchImageLayer, value: number, fromSlider = false): void => {
    const ratio = layer.height > 0 ? layer.width / layer.height : 1
    applyLayerPatch({
      ...layer,
      height: value,
      width: lockAspect ? clamp(Math.round(value * ratio), 1, MAX_WORKBENCH_LAYER_SIDE) : layer.width,
    }, fromSlider)
  }
  /** Practical slider span: enough room for 2× artwork/document growth while
   *  the numeric field remains the way to enter extreme up-to-65535 sizes. */
  const imageSliderMax = (layer: WorkbenchImageLayer): number => clamp(Math.max(
    2048, Math.ceil(layer.asset.width * 2), Math.ceil(layer.asset.height * 2),
    document.width * 2, document.height * 2, layer.width, layer.height,
  ), 1, MAX_WORKBENCH_LAYER_SIDE)
  const textSliderMax = (layer: WorkbenchTextLayer): number => clamp(Math.max(
    2048, document.width * 2, layer.width,
  ), 1, MAX_WORKBENCH_LAYER_SIDE)
  const centerLayer = (layer: WorkbenchLayer): void => {
    const height = layer.type === 'image' ? layer.height : textHandleHeight(layer)
    patch({ ...layer, x: Math.round((document.width - layer.width) / 2), y: Math.round((document.height - height) / 2) })
  }
  const resetImageLayer = (layer: WorkbenchImageLayer): void => {
    const width = clamp(Math.round(layer.asset.width), 1, MAX_WORKBENCH_LAYER_SIDE)
    const height = clamp(Math.round(layer.asset.height), 1, MAX_WORKBENCH_LAYER_SIDE)
    patch({
      ...layer,
      width,
      height,
      rotation: normalizeRotation(0),
      x: Math.round((document.width - width) / 2),
      y: Math.round((document.height - height) / 2),
    })
  }
  const moveLayerByDrag = (sourceId: string, targetId: string, placement: 'above' | 'below'): void => {
    if (busy || sourceId === targetId) return
    const next = moveWorkbenchLayer(current.current, sourceId, targetId, placement)
    if (next === current.current) return
    commit(next)
  }
  const deleteLayerById = (layerId: string): void => {
    if (busy) return
    const latest = current.current
    if (!latest.layers.some(layer => layer.id === layerId)) return
    commit({ ...latest, layers: latest.layers.filter(layer => layer.id !== layerId) })
    if (selectedId === layerId) setSelectedId(null)
    if (editingLayerRef.current === layerId) {
      editingLayerRef.current = null
      setEditingLayerId(null)
      setLayerNameDraft('')
    }
    setLayerMenu(currentMenu => currentMenu?.layerId === layerId ? null : currentMenu)
  }
  const startLayerRename = (layerId: string): void => {
    if (busy) return
    const target = current.current.layers.find(layer => layer.id === layerId)
    if (target === undefined) return
    setSelectedId(layerId)
    editingLayerRef.current = layerId
    setEditingLayerId(layerId)
    setLayerNameDraft(target.name ?? layerLabel(target))
    setLayerMenu(null)
    setDraggingLayerId(null)
    setLayerDropTarget(null)
  }
  /** Commit (Enter/blur) or cancel (Escape) one inline layer-name edit. */
  const finishLayerRename = (save: boolean): void => {
    const layerId = editingLayerRef.current
    if (layerId === null) return
    editingLayerRef.current = null
    setEditingLayerId(null)
    const draft = layerNameDraft.trim().slice(0, 200)
    setLayerNameDraft('')
    if (!save) return
    const target = current.current.layers.find(layer => layer.id === layerId)
    if (target === undefined) return
    const before = target.name ?? ''
    // Typing/confirming the fallback label (for example "图片图层") on a layer
    // that has no custom name is not a change.
    if (draft === before || (before === '' && draft === layerLabel(target))) return
    applyLayerPatch({ ...target, name: draft === '' ? undefined : draft })
  }
  const openLayerMenu = (event: ReactMouseEvent<HTMLDivElement>, layerId: string): void => {
    if (busy) return
    event.preventDefault()
    event.stopPropagation()
    finishLayerRename(true)
    setSelectedId(layerId)
    const width = 172
    const height = 92
    const maxX = Math.max(8, globalThis.innerWidth - width - 8)
    const maxY = Math.max(8, globalThis.innerHeight - height - 8)
    setLayerMenu({
      layerId,
      x: clamp(Math.round(event.clientX), 8, maxX),
      y: clamp(Math.round(event.clientY), 8, maxY),
    })
  }

  if (meta === null) {
    return createPortal(<div className={css.backdrop} data-layer-workbench="" data-canvas-no-zoom="" onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <section className={css.dialog} role="dialog" aria-modal="true" aria-label={tt('poster.title')}>
        <header className={css.header}>
          <div><strong>{tt('poster.title')}</strong><small>{tt('poster.hint')}</small></div>
          <button type="button" onClick={() => { void close() }} aria-label={tt('canvas.close')}>×</button>
        </header>
        <div className={css.instanceLoading} role={saveState === 'error' ? 'alert' : 'status'}>
          {saveState === 'error' ? (error || tt('workbench.instance.loadFailed')) : tt('workbench.instance.loading')}
        </div>
      </section>
    </div>, globalThis.document.body)
  }
  const displayTitle = meta.title.trim() === '' ? tt('workbench.instance.untitled') : meta.title

  return createPortal(<div className={css.backdrop} data-layer-workbench="" data-canvas-no-zoom="" data-drop-active={dropActive ? '' : undefined}
    onDragEnter={handleDragEnter}
    onDragOver={handleDragOver}
    onDragLeave={handleDragLeave}
    onDrop={handleDrop}
    onPointerDown={event => {
      event.stopPropagation()
      if (layerMenu !== null) setLayerMenu(null)
    }} onWheel={event => {
      event.stopPropagation()
      if (layerMenu !== null) setLayerMenu(null)
    }} onPaste={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation()
    // The nested gallery picker owns Escape/Tab/shortcuts while it is open.
    if (pickerOpen) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (layerMenu !== null) { setLayerMenu(null); return }
      if (editingLayerRef.current !== null) { finishLayerRename(false); return }
      void close()
      return
    }
    if (event.key === 'Tab') {
      const items = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type=hidden]), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? [])]
      const first = items[0]
      const last = items[items.length - 1]
      const active = globalThis.document.activeElement
      if (event.shiftKey && (active === first || active === dialogRef.current)) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && (active === last || active === dialogRef.current)) {
        event.preventDefault()
        first?.focus()
      }
    }
    const editing = (event.target as HTMLElement | null)?.matches?.('input, textarea, select, [contenteditable="true"], [data-dsh-select]') ?? false
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !editing) {
      event.preventDefault()
      if (!busy) { if (event.shiftKey) redo(); else undo() }
      return
    }
    const arrow = event.key === 'ArrowLeft' ? [-1, 0] : event.key === 'ArrowRight' ? [1, 0] : event.key === 'ArrowUp' ? [0, -1] : event.key === 'ArrowDown' ? [0, 1] : null
    if (arrow !== null && selected !== undefined && !busy && !editing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      const step = event.shiftKey ? 10 : 1
      patch({ ...selected, x: clamp(selected.x + arrow[0] * step, -MAX_WORKBENCH_COORD, MAX_WORKBENCH_COORD), y: clamp(selected.y + arrow[1] * step, -MAX_WORKBENCH_COORD, MAX_WORKBENCH_COORD) })
    }
  }}>
    <section ref={dialogRef} className={css.dialog} role="dialog" aria-modal="true" aria-label={tt('poster.title')} tabIndex={-1}>
      <header className={css.header}>
        <div className={css.headerMain}>
          <div><strong>{tt('poster.title')}</strong><small>{tt('poster.hint')}</small></div>
          <div className={css.instanceBar}>
            <InstanceSwitcher
              instances={instances}
              currentId={meta.id}
              currentTitle={displayTitle}
              disabled={busy}
              onSelect={nextId => { void switchInstance(nextId) }}
              onToggleFavorite={instance => { void toggleFavorite(instance.id, instance.favorite !== true) }}
              onDelete={removeId => { void removeInstance(removeId) }}
            />
            <button type="button" className={css.instanceIconButton} disabled={busy} aria-label={tt('workbench.instance.new')} title={tt('workbench.instance.new')} onClick={() => { void createInstance() }}>
              <Plus size={15} aria-hidden="true" />
            </button>
            {renamingTitle ? <input
              className={css.instanceTitleInput}
              autoFocus
              aria-label={tt('workbench.instance.rename')}
              value={meta.title}
              onChange={event => changeTitle(event.target.value)}
              onBlur={() => setRenamingTitle(false)}
              onKeyDown={event => {
                event.stopPropagation()
                if (event.key === 'Enter' || event.key === 'Escape') setRenamingTitle(false)
              }}
            /> : <button type="button" className={css.instanceIconButton} disabled={busy} aria-label={tt('workbench.instance.rename')} title={tt('workbench.instance.rename')} onClick={() => setRenamingTitle(true)}>
              <Pencil size={15} aria-hidden="true" />
            </button>}
            <span className={css.instanceSaveState} data-state={saveState}>
              {saveState === 'saving' ? tt('canvas.saving') : saveState === 'saved' ? tt('canvas.saved') : saveState === 'error' ? tt('canvas.saveFailed') : tt('poster.loading')}
            </span>
          </div>
        </div>
        <button type="button" disabled={busy} onClick={() => { void close() }} aria-label={tt('canvas.close')}>×</button>
      </header>
      <div className={css.toolbar}>
        <button type="button" disabled={busy || document.layers.length >= MAX_WORKBENCH_LAYERS} onClick={addText}>{tt('poster.addText')}</button>
        <button type="button" disabled={busy || document.layers.length >= MAX_WORKBENCH_LAYERS} onClick={() => setPickerOpen(true)}>{tt('poster.addLogo')}</button>
        <button type="button" disabled={busy || history.current.length === 0} onClick={undo}>{tt('poster.undo')}</button>
        <button type="button" disabled={busy || future.current.length === 0} onClick={redo}>{tt('poster.redo')}</button>
        <span>{document.width} × {document.height} · {document.layers.length}/{MAX_WORKBENCH_LAYERS}</span>
      </div>
      <div className={css.body}>
        <div className={css.preview}>
          <div
            ref={viewportRef}
            className={css.viewport}
            data-panning={panning ? '' : undefined}
            data-pan-tool={panMode ? '' : undefined}
            onPointerDown={startPan}
            onPointerMove={movePan}
            onPointerUp={finishPan}
            onPointerCancel={finishPan}
            onLostPointerCapture={finishPan}
          >
            <canvas ref={canvasRef} className={css.previewCanvas} aria-label={tt('poster.preview')} />
            <div
              className={css.world}
              data-pan-tool={panMode ? '' : undefined}
              style={{
                // Infinite workspace: world handles use the same centre + pan
                // transform as the viewport-sized canvas drawing behind them.
                transform: `translate(${viewportSize.width / 2 + view.panX - document.width / 2 * view.zoom}px, ${viewportSize.height / 2 + view.panY - document.height / 2 * view.zoom}px) scale(${view.zoom})`,
                visibility: viewportSize.width > 0 && viewportSize.height > 0 ? undefined : 'hidden',
              }}
            >
              {document.layers.map(layer => layer.visible === false ? null : <button
                key={layer.id}
                type="button"
                className={css.layerHandle}
                data-selected={layer.id === selectedId ? '' : undefined}
                aria-label={layerLabel(layer)}
                style={{
                  left: `${layer.x}px`,
                  top: `${layer.y}px`,
                  width: `${layer.width}px`,
                  height: `${layer.type === 'image' ? layer.height : textHandleHeight(layer)}px`,
                  transform: layer.type === 'image' && (layer.rotation ?? 0) !== 0 ? `rotate(${layer.rotation}deg)` : undefined,
                }}
                disabled={busy}
                onClick={() => setSelectedId(layer.id)}
                onPointerDown={event => startDrag(event, layer)}
                onPointerMove={move}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
                onLostPointerCapture={finishDrag}
              />)}
            </div>
            {ready && document.background === undefined && document.layers.length === 0 ? <div className={css.emptyHint} aria-hidden="true">
              <strong>{tt('workbench.emptyTitle')}</strong>
              <span>{tt('workbench.emptyHint')}</span>
            </div> : null}
          </div>
          <div className={css.zoomBar}>
            <small>{tt('workbench.zoomHint')}</small>
            <div className={css.zoomControls} role="group" aria-label={tt('workbench.zoom')}>
              <button type="button" aria-label={tt('workbench.zoomOut')} title={tt('workbench.zoomOut')} disabled={busy || viewportSize.width <= 0 || view.zoom <= MIN_WORKBENCH_ZOOM + 1e-6} onClick={() => zoomBy(1 / WORKBENCH_ZOOM_STEP)}>−</button>
              <output aria-label={tt('workbench.zoom')}>{Math.round(view.zoom * 100)}%</output>
              <button type="button" aria-label={tt('workbench.zoomIn')} title={tt('workbench.zoomIn')} disabled={busy || viewportSize.width <= 0 || view.zoom >= MAX_WORKBENCH_ZOOM - 1e-6} onClick={() => zoomBy(WORKBENCH_ZOOM_STEP)}>+</button>
              <button type="button" aria-pressed={panMode} data-active={panMode ? '' : undefined} title={tt('workbench.panHint')} disabled={busy || viewportSize.width <= 0} onClick={() => { panDrag.current = null; setPanning(false); setPanMode(value => !value) }}>{tt('workbench.panTool')}</button>
              <button type="button" disabled={busy || viewportSize.width <= 0} onClick={fitContentView}>{tt('workbench.zoomFit')}</button>
              <button type="button" data-active={Math.abs(view.zoom - 1) < 0.005 ? '' : undefined} disabled={busy || viewportSize.width <= 0} onClick={() => changeZoom(1)}>{tt('workbench.zoomActual')}</button>
            </div>
          </div>
          {!ready ? <p role="status">{tt('poster.loading')}</p> : null}
        </div>
        <aside className={css.inspector}>
          <strong>{tt('poster.layers')}</strong>
          <div className={css.layerList} onScroll={() => { if (layerMenu !== null) setLayerMenu(null) }}>
            {[...document.layers].reverse().map(layer => {
              const shown = layer.visible !== false
              const dragging = draggingLayerId === layer.id
              const dropPlacement = layerDropTarget?.id === layer.id ? layerDropTarget.placement : undefined
              return <div
                key={layer.id}
                className={css.layerRow}
                data-active={layer.id === selectedId ? '' : undefined}
                data-dragging={dragging ? '' : undefined}
                data-drag-over={dropPlacement}
                data-editing={editingLayerId === layer.id ? '' : undefined}
                onContextMenu={event => openLayerMenu(event, layer.id)}
                onDragOver={event => {
                  if (busy || draggingLayerId === null || draggingLayerId === layer.id) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  const rect = event.currentTarget.getBoundingClientRect()
                  const placement = event.clientY < rect.top + rect.height / 2 ? 'above' : 'below'
                  setLayerDropTarget(current => current?.id === layer.id && current.placement === placement ? current : { id: layer.id, placement })
                }}
                onDragLeave={event => {
                  const related = event.relatedTarget instanceof Node ? event.relatedTarget : null
                  if (related !== null && event.currentTarget.contains(related)) return
                  setLayerDropTarget(current => current?.id === layer.id ? null : current)
                }}
                onDrop={event => {
                  if (busy) return
                  event.preventDefault()
                  const sourceId = draggingLayerId ?? event.dataTransfer.getData('text/plain')
                  setDraggingLayerId(null)
                  setLayerDropTarget(null)
                  if (sourceId === '' || sourceId === layer.id) return
                  const rect = event.currentTarget.getBoundingClientRect()
                  const placement = event.clientY < rect.top + rect.height / 2 ? 'above' : 'below'
                  moveLayerByDrag(sourceId, layer.id, placement)
                }}
              >
                <button type="button" className={css.layerVisibility} aria-pressed={shown} aria-label={tt(shown ? 'workbench.hide' : 'workbench.show')} title={tt(shown ? 'workbench.hide' : 'workbench.show')} disabled={busy} onClick={() => patch({ ...layer, visible: !shown })}>
                  {shown ? <Eye size={14} /> : <EyeOff size={14} />}
                </button>
                {editingLayerId === layer.id ? <input
                  ref={renameInputRef}
                  type="text"
                  className={css.layerRenameInput}
                  aria-label={tt('workbench.name')}
                  maxLength={200}
                  value={layerNameDraft}
                  onChange={event => setLayerNameDraft(event.currentTarget.value)}
                  onClick={event => event.stopPropagation()}
                  onDoubleClick={event => event.stopPropagation()}
                  onBlur={() => finishLayerRename(true)}
                  onKeyDown={event => {
                    event.stopPropagation()
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      finishLayerRename(true)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      finishLayerRename(false)
                    }
                  }}
                /> : <button
                  type="button"
                  className={css.layerSelect}
                  draggable={!busy}
                  disabled={busy}
                  onDragStart={event => {
                    if (busy) { event.preventDefault(); return }
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', layer.id)
                    setSelectedId(layer.id)
                    setDraggingLayerId(layer.id)
                    setLayerDropTarget(null)
                  }}
                  onDragEnd={() => { setDraggingLayerId(null); setLayerDropTarget(null) }}
                  onClick={() => setSelectedId(layer.id)}
                  onDoubleClick={event => {
                    event.preventDefault()
                    event.stopPropagation()
                    startLayerRename(layer.id)
                  }}
                  title={layerLabel(layer)}
                >{layerLabel(layer)}</button>}
                <button
                  type="button"
                  className={css.layerDelete}
                  aria-label={tt('workbench.deleteLayer')}
                  title={tt('workbench.deleteLayer')}
                  disabled={busy}
                  onClick={() => deleteLayerById(layer.id)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            })}
          </div>
          <small>{tt('workbench.reorderHint')}</small>
          <small>{document.layers.length === 0 ? tt('workbench.noBaseHint') : tt('workbench.layersHint')}</small>
          {selected !== undefined ? <fieldset className={css.controls} disabled={busy}>
            <label>{tt('workbench.name')}<input aria-label={tt('workbench.name')} maxLength={200} value={selected.name ?? layerLabel(selected)} onChange={event => patch({ ...selected, name: event.target.value })} /></label>
            {selected.type === 'text' ? <>
              <label>{tt('poster.text')}<textarea aria-label={tt('poster.text')} maxLength={4000} value={selected.text} onChange={event => patch({ ...selected, text: event.target.value })} /></label>
              <label>{tt('poster.font')}<select aria-label={tt('poster.font')} value={selected.fontFamily} onChange={event => patch({ ...selected, fontFamily: event.target.value as WorkbenchTextLayer['fontFamily'] })}><option value="sans-serif">{tt('poster.sans')}</option><option value="serif">{tt('poster.serif')}</option><option value="monospace">{tt('poster.mono')}</option></select></label>
              {numberField(tt('poster.fontSize'), selected.fontSize, 8, 512, value => patch({ ...selected, fontSize: value }))}
              <label>{tt('poster.color')}<input aria-label={tt('poster.color')} type="color" value={selected.color} onChange={event => patch({ ...selected, color: event.target.value })} /></label>
              <label className={css.check}><input aria-label={tt('poster.bold')} type="checkbox" checked={selected.bold} onChange={event => patch({ ...selected, bold: event.target.checked })} />{tt('poster.bold')}</label>
              <label>{tt('poster.align')}<select aria-label={tt('poster.align')} value={selected.align} onChange={event => patch({ ...selected, align: event.target.value as WorkbenchTextLayer['align'] })}><option value="left">{tt('poster.left')}</option><option value="center">{tt('poster.center')}</option><option value="right">{tt('poster.right')}</option></select></label>
            </> : null}
            <div className={css.row}>
              {numberField('X', selected.x, -MAX_WORKBENCH_COORD, MAX_WORKBENCH_COORD, value => patch({ ...selected, x: value }))}
              {numberField('Y', selected.y, -MAX_WORKBENCH_COORD, MAX_WORKBENCH_COORD, value => patch({ ...selected, y: value }))}
            </div>
            {selected.type === 'image' ? <>
              <label className={css.check}><input aria-label={tt('workbench.lockAspect')} type="checkbox" checked={lockAspect} onChange={event => setLockAspect(event.target.checked)} />{tt('workbench.lockAspect')}</label>
              <div className={css.row}>
                {sizeField(tt('poster.width'), selected.width, MAX_WORKBENCH_LAYER_SIDE, imageSliderMax(selected), (value, fromSlider) => changeImageWidth(selected, value, fromSlider))}
                {sizeField(tt('workbench.height'), selected.height, MAX_WORKBENCH_LAYER_SIDE, imageSliderMax(selected), (value, fromSlider) => changeImageHeight(selected, value, fromSlider))}
              </div>
              {numberField(tt('workbench.rotation'), normalizeRotation(selected.rotation ?? 0), -180, 179, value => patch({ ...selected, rotation: normalizeRotation(value) }))}
              <label className={css.check}><input aria-label={tt('workbench.outline')} type="checkbox" checked={selected.outline === true} onChange={event => patch({ ...selected, outline: event.target.checked })} />{tt('workbench.outline')}</label>
              <small className={css.hint}>{tt('workbench.outlineHint')}</small>
            </> : sizeField(tt('poster.width'), selected.width, MAX_WORKBENCH_LAYER_SIDE, textSliderMax(selected), (value, fromSlider) => applyLayerPatch({ ...selected, width: value }, fromSlider))}
            {numberField(tt('workbench.opacity'), Math.round((selected.opacity ?? 1) * 100), 0, 100, value => patch({ ...selected, opacity: value / 100 }))}
            <div className={css.row}>
              <button type="button" onClick={() => centerLayer(selected)}>{tt('workbench.center')}</button>
              {selected.type === 'image' ? <button type="button" onClick={() => resetImageLayer(selected)}>{tt('workbench.originalSize')}</button> : null}
            </div>
            <small className={css.hint}>{tt('workbench.nudgeHint')}</small>
          </fieldset> : <p>{tt('poster.selectHint')}</p>}
        </aside>
      </div>
      {error ? <p className={css.error} role="alert">{error}</p> : null}
      <footer className={css.footer}>
        <small>{tt('workbench.instance.saveHint')}</small>
        <button type="button" disabled={busy || !ready} onClick={() => { void output(false) }}>{tt('poster.export')}</button>
        <button type="button" className={css.primary} disabled={busy || !ready} onClick={() => { void output(true) }}>{busy ? tt('poster.working') : tt('workbench.instance.synthesize')}</button>
      </footer>
      {dropActive && !pickerOpen && !busy ? <div className={css.dropOverlay} role="status">
        <div className={css.dropOverlayCard}>
          <strong>{tt('workbench.dropTitle')}</strong>
          <span>{tt('workbench.dropHint')}</span>
        </div>
      </div> : null}
    </section>
    {layerMenu !== null ? (() => {
      const menuLayer = document.layers.find(layer => layer.id === layerMenu.layerId)
      if (menuLayer === undefined) return null
      return <div
        className={css.layerMenu}
        role="menu"
        aria-label={tt('workbench.layerMenu')}
        style={{ left: layerMenu.x, top: layerMenu.y }}
        onPointerDown={event => event.stopPropagation()}
        onWheel={event => event.stopPropagation()}
        onContextMenu={event => event.preventDefault()}
      >
        <button type="button" role="menuitem" autoFocus onClick={() => startLayerRename(menuLayer.id)}>
          <Pencil size={14} aria-hidden="true" />{tt('workbench.renameLayer')}
        </button>
        <button type="button" role="menuitem" className={css.layerMenuDanger} onClick={() => deleteLayerById(menuLayer.id)}>
          <Trash2 size={14} aria-hidden="true" />{tt('workbench.deleteLayer')}
        </button>
      </div>
    })() : null}
    {pickerOpen ? <div
      ref={pickerHostRef}
      onKeyDown={event => {
        // ImageManager's own window-level capture handler consumes Escape for
        // its context/preview overlays first. This handles the ordinary picker
        // and traps Tab inside the topmost modal.
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          setPickerOpen(false)
          return
        }
        if (event.key !== 'Tab') return
        const items = [...(pickerHostRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type=hidden]), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? [])]
        const first = items[0]
        const last = items[items.length - 1]
        const active = globalThis.document.activeElement
        if (event.shiftKey && active === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first?.focus()
        }
      }}
    >
      <ImageManager
        api={api}
        initialTab="gallery"
        confirmLabel={tt('workbench.pickConfirm')}
        onClose={() => { setPickerOpen(false) }}
        onAssets={addImageAssets}
      />
    </div> : null}
  </div>, globalThis.document.body)
}
