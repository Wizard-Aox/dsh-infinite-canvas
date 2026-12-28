/**
 * 图片管理 (image manager), opened from the canvas dock.
 *
 * Tabs:
 *  - 素材库: nested folders + individual images, multi-select or per-card move/delete.
 *  - 上传图片: local uploads land in a host-persisted temporary area; images can
 *    then be moved into any 素材库 folder (or deleted).
 *  - 历史生成: generated images; individual images can be added to the canvas,
 *    moved into 素材库 folders, or deleted.
 *
 * The modal keeps the original picker visual language while adding folder
 * management and per-image operations.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronDown, ChevronRight, Eye, Folder, FolderOpen, FolderPlus, Image as ImageIcon,
  Layers, Pencil, Trash2, Upload, X,
} from 'lucide-react'
import type { ImageGenApi } from './api.ts'
import { errorMessage, tt } from './helpers.ts'
import type { CanvasAssetRef, GalleryContents, GalleryFolder, GalleryImageRef, HistoryEntry, HistoryEntryInput, TempUploadedImage } from '../protocol.ts'
import css from './canvas-workspace.module.css'

type ManagerTab = 'gallery' | 'upload' | 'history'
type ManagerSource = 'gallery' | 'history' | 'temp'
type DeleteConfirm =
  | { kind: 'images'; items: ManagerImage[] }
  | { kind: 'folder'; folder: GalleryFolder }

interface ManagerImage {
  key: string
  source: ManagerSource
  url: string
  mime: string
  width?: number
  height?: number
  prompt: string
  model: string
  meta: string
  entry?: HistoryEntry
  imageIndex?: number
  temp?: TempUploadedImage
}

interface MoveDialogState {
  source: ManagerSource
  items: ManagerImage[]
}

function randomId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  return `${prefix}-${uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`
}

function readImageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 })
    image.onerror = () => reject(new Error('image size unavailable'))
    image.src = src
  })
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('failed to read local file'))
    reader.readAsDataURL(file)
  })
}

function dataUrlParts(dataUrl: string): { mime: string; b64: string } {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.*)$/su.exec(dataUrl.trim())
  if (match === null || match[1] === undefined || match[2] === undefined) throw new Error('unsupported image data')
  return { mime: match[1], b64: match[2] }
}

async function fetchImageData(url: string, fallbackMime: string): Promise<{ mime: string; b64: string }> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const blob = await response.blob()
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('image read failed'))
    reader.readAsDataURL(blob)
  })
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.*)$/su.exec(dataUrl)
  if (match === null || match[1] === undefined || match[2] === undefined) return { mime: fallbackMime, b64: dataUrl.slice(dataUrl.indexOf(',') + 1) }
  return { mime: match[1], b64: match[2] }
}

/** Inline folder-name input: auto-focused and text-selected when a folder is
 *  created or renamed. Enter/blur commits, Escape cancels. */
function FolderNameEditor(props: { initial: string; onCommit: (name: string) => void; onCancel: () => void }): React.JSX.Element {
  const [value, setValue] = useState(props.initial)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const finished = useRef(false)
  useEffect(() => {
    const input = inputRef.current
    if (input === null) return
    input.focus()
    input.select()
  }, [])
  const finish = (save: boolean): void => {
    if (finished.current) return
    finished.current = true
    if (save) props.onCommit(value)
    else props.onCancel()
  }
  return <input
    ref={inputRef}
    className={css.folderNameInput}
    value={value}
    maxLength={80}
    aria-label={tt('canvas.imageManager.folderName')}
    onChange={event => setValue(event.target.value)}
    onClick={event => { event.stopPropagation() }}
    onPointerDown={event => { event.stopPropagation() }}
    onBlur={() => { finish(true) }}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        finish(true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish(false)
      }
    }}
  />
}

/** Inline editor for a library image's display name. */
function ImageNameEditor(props: { initial: string; onCommit: (name: string) => void; onCancel: () => void }): React.JSX.Element {
  const [value, setValue] = useState(props.initial)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const finished = useRef(false)
  useEffect(() => {
    const input = inputRef.current
    if (input === null) return
    input.focus()
    input.select()
  }, [])
  const finish = (save: boolean): void => {
    if (finished.current) return
    finished.current = true
    if (save) props.onCommit(value)
    else props.onCancel()
  }
  return <input
    ref={inputRef}
    className={css.pickerCardNameInput}
    value={value}
    maxLength={80}
    aria-label={tt('canvas.imageManager.imageName')}
    onChange={event => setValue(event.target.value)}
    onClick={event => { event.stopPropagation() }}
    onDoubleClick={event => { event.stopPropagation() }}
    onPointerDown={event => { event.stopPropagation() }}
    onBlur={() => { finish(true) }}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        finish(true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish(false)
      }
    }}
  />
}

/**
 * A consumer of selected library images (for example the layer workbench).
 * Keeping destinations data-driven lets the picker's "Add to…" entry grow
 * without coupling the gallery modal to any particular canvas tool.
 */
export interface ImageManagerDestination {
  id: string
  label: string
  onSelect: (assets: CanvasAssetRef[]) => void | Promise<void>
}

export interface ImageManagerProps {
  api: ImageGenApi
  initialTab?: ManagerTab
  onClose: () => void
  onAssets: (assets: CanvasAssetRef[]) => void | Promise<void>
  /** Optional footer primary action label; defaults to "Add to canvas". */
  confirmLabel?: string
  /** Optional "Add to…" destinations for the footer and context menu. */
  destinations?: readonly ImageManagerDestination[]
}

/** Small in-memory cache of generated thumbnail object URLs (bounded LRU-ish). */
const thumbnailCache = new Map<string, string>()
const THUMBNAIL_CACHE_LIMIT = 400
function rememberThumbnail(sourceUrl: string, objectUrl: string): void {
  thumbnailCache.set(sourceUrl, objectUrl)
  if (thumbnailCache.size <= THUMBNAIL_CACHE_LIMIT) return
  const oldest = thumbnailCache.keys().next().value
  if (typeof oldest !== 'string' || oldest === sourceUrl) return
  const oldUrl = thumbnailCache.get(oldest)
  thumbnailCache.delete(oldest)
  if (oldUrl !== undefined) URL.revokeObjectURL(oldUrl)
}

/**
 * Lazy, downscaled card thumbnail: cards outside the near viewport do not
 * load anything; visible originals are decoded off-DOM and downscaled to a
 * small cached WebP so the grid never keeps full-resolution images in the DOM.
 */
function ThumbnailImage(props: { item: ManagerImage }): React.JSX.Element {
  const { item } = props
  const holderRef = useRef<HTMLDivElement | null>(null)
  const [src, setSrc] = useState<string | undefined>(() => thumbnailCache.get(item.url))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const cached = thumbnailCache.get(item.url)
    if (cached !== undefined) {
      setSrc(cached)
      setFailed(false)
      return
    }
    setSrc(undefined)
    setFailed(false)
    let disposed = false
    let observer: IntersectionObserver | undefined
    const generate = (): void => {
      if (disposed) return
      const image = new Image()
      image.decoding = 'async'
      image.onerror = () => { if (!disposed) setFailed(true) }
      image.onload = () => {
        if (disposed) return
        try {
          const sourceWidth = image.naturalWidth || 1
          const sourceHeight = image.naturalHeight || 1
          const scale = Math.min(1, 360 / Math.max(sourceWidth, sourceHeight))
          const width = Math.max(1, Math.round(sourceWidth * scale))
          const height = Math.max(1, Math.round(sourceHeight * scale))
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const context = canvas.getContext('2d')
          if (context === null) throw new Error('thumbnail context unavailable')
          context.drawImage(image, 0, 0, width, height)
          canvas.toBlob(blob => {
            if (disposed) return
            if (blob === null) {
              setFailed(true)
              return
            }
            const objectUrl = URL.createObjectURL(blob)
            rememberThumbnail(item.url, objectUrl)
            setSrc(objectUrl)
          }, 'image/webp', 0.82)
        } catch {
          if (!disposed) setFailed(true)
        }
      }
      image.src = item.url
    }
    if (typeof IntersectionObserver !== 'function') {
      generate()
    } else {
      const holder = holderRef.current
      if (holder === null) {
        generate()
      } else {
        observer = new IntersectionObserver(entries => {
          if (!entries.some(entry => entry.isIntersecting)) return
          observer?.disconnect()
          observer = undefined
          generate()
        }, { rootMargin: '240px' })
        observer.observe(holder)
      }
    }
    return () => {
      disposed = true
      observer?.disconnect()
    }
  }, [item.url])
  return <div ref={holderRef} className={css.pickerCardThumb} data-loading={src === undefined && !failed ? '' : undefined}>
    {src !== undefined
      ? <img draggable={false} decoding="async" src={src} alt={item.prompt} />
      : failed
        ? <img draggable={false} loading="lazy" decoding="async" src={item.url} alt={item.prompt} />
        : <span className={css.pickerCardThumbPlaceholder} aria-hidden="true"><ImageIcon size={20} strokeWidth={1.4} /></span>}
  </div>
}

export function ImageManager(props: ImageManagerProps): React.JSX.Element {
  const { api } = props
  const [tab, setTab] = useState<ManagerTab>(props.initialTab ?? 'gallery')
  const [galleryContents, setGalleryContents] = useState<GalleryContents>({ entries: [], folders: [] })
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([])
  const [tempItems, setTempItems] = useState<TempUploadedImage[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null)
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set())
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const [renamingImageKey, setRenamingImageKey] = useState<string | null>(null)
  const [moveDialog, setMoveDialog] = useState<MoveDialogState | null>(null)
  const [moveExpanded, setMoveExpanded] = useState<Set<string>>(() => new Set())
  const [selectedMoveTarget, setSelectedMoveTarget] = useState<{ folderId: string | null } | null>(null)
  const [confirmDialog, setConfirmDialog] = useState<DeleteConfirm | null>(null)
  const [previewItem, setPreviewItem] = useState<ManagerImage | null>(null)
  const [previewView, setPreviewView] = useState<{ scale: number; x: number; y: number }>({ scale: 1, x: 0, y: 0 })
  const previewStageRef = useRef<HTMLDivElement | null>(null)
  const previewDragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ item: ManagerImage; x: number; y: number } | null>(null)
  /** The context menu is already a nested layer, so its destination list expands in place. */
  const [contextDestinationOpen, setContextDestinationOpen] = useState(false)
  /** Footer "Add to…" popover, positioned upward inside the modal. */
  const [footerDestinationOpen, setFooterDestinationOpen] = useState(false)
  const destinations = props.destinations ?? []

  const folders = galleryContents.folders
  const entries = galleryContents.entries

  useEffect(() => {
    let disposed = false
    setLoading(true)
    void Promise.all([api.galleryContents(), api.historyList(), api.tempUploadList()]).then(([gallery, history, temp]) => {
      if (disposed) return
      setGalleryContents(gallery)
      setHistoryEntries(history)
      setTempItems(temp)
    }).catch(caught => {
      if (!disposed) setError(errorMessage(caught))
    }).finally(() => {
      if (!disposed) setLoading(false)
    })
    return () => { disposed = true }
  }, [api])

  useEffect(() => {
    if (confirmDialog === null && moveDialog === null && previewItem === null && contextMenu === null && !footerDestinationOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      if (previewItem !== null) {
        setPreviewItem(null)
        return
      }
      if (contextMenu !== null) {
        setContextMenu(null)
        setContextDestinationOpen(false)
        return
      }
      if (footerDestinationOpen) {
        setFooterDestinationOpen(false)
        return
      }
      if (busy) return
      if (confirmDialog !== null) setConfirmDialog(null)
      else if (moveDialog !== null) setMoveDialog(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('keydown', onKeyDown, true) }
  }, [confirmDialog, moveDialog, previewItem, contextMenu, footerDestinationOpen, busy])

  useEffect(() => {
    setPreviewView({ scale: 1, x: 0, y: 0 })
    previewDragRef.current = null
  }, [previewItem?.key])

  const zoomPreviewBy = (factor: number): void => {
    setPreviewView(previous => {
      const scale = Math.min(8, Math.max(0.5, previous.scale * factor))
      if (scale === previous.scale) return previous
      const ratio = scale / previous.scale
      return { scale, x: previous.x * ratio, y: previous.y * ratio }
    })
  }

  /** Wheel zoom keeps the pixel under the pointer anchored in place. */
  const handlePreviewWheel = (event: ReactWheelEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    const stage = previewStageRef.current
    if (stage === null) return
    const rect = stage.getBoundingClientRect()
    const pointX = event.clientX - (rect.left + rect.width / 2)
    const pointY = event.clientY - (rect.top + rect.height / 2)
    const factor = Math.exp(-event.deltaY * 0.0015)
    setPreviewView(previous => {
      const scale = Math.min(8, Math.max(0.5, previous.scale * factor))
      if (scale === previous.scale) return previous
      const ratio = scale / previous.scale
      return {
        scale,
        x: pointX - (pointX - previous.x) * ratio,
        y: pointY - (pointY - previous.y) * ratio,
      }
    })
  }

  const beginPreviewDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || previewView.scale <= 1) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    previewDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: previewView.x,
      originY: previewView.y,
    }
  }

  const movePreviewDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = previewDragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    setPreviewView(previous => ({
      ...previous,
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    }))
  }

  const endPreviewDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (previewDragRef.current?.pointerId !== event.pointerId) return
    previewDragRef.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId) === true) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const folderById = useMemo(() => new Map(folders.map(folder => [folder.id, folder] as const)), [folders])
  const foldersByParent = useMemo(() => {
    const map = new Map<string | null, GalleryFolder[]>()
    for (const folder of folders) {
      const key = folder.parentId ?? null
      const list = map.get(key) ?? []
      list.push(folder)
      map.set(key, list)
    }
    return map
  }, [folders])
  const childrenOf = (parentId: string | null): GalleryFolder[] => foldersByParent.get(parentId) ?? []

  const folderOptions = useMemo(() => {
    const out: Array<{ folder: GalleryFolder; depth: number }> = []
    const walk = (parentId: string | null, depth: number): void => {
      for (const folder of folders) {
        if ((folder.parentId ?? null) !== parentId) continue
        out.push({ folder, depth })
        walk(folder.id, depth + 1)
      }
    }
    walk(null, 0)
    return out
  }, [folders])

  const currentPath = useMemo(() => {
    const path: GalleryFolder[] = []
    const seen = new Set<string>()
    let id: string | null = currentFolderId
    while (id !== null && !seen.has(id)) {
      seen.add(id)
      const folder = folderById.get(id)
      if (folder === undefined) break
      path.unshift(folder)
      id = folder.parentId ?? null
    }
    return path
  }, [currentFolderId, folderById])

  const galleryItems = useMemo<ManagerImage[]>(() => {
    const list: ManagerImage[] = []
    for (const entry of entries) {
      if ((entry.folderId ?? null) !== currentFolderId) continue
      entry.images.forEach((image, index) => {
        const meta = [entry.model, `${index + 1}/${entry.images.length}`].filter(part => part !== '').join(' · ')
        list.push({
          key: `g:${entry.id}:${index}`,
          source: 'gallery',
          url: image.url,
          mime: image.mime,
          ...image.width === undefined ? {} : { width: image.width },
          ...image.height === undefined ? {} : { height: image.height },
          prompt: entry.title || entry.prompt || tt('canvas.untitledWork'),
          model: entry.model,
          meta,
          entry,
          imageIndex: index,
        })
      })
    }
    return list
  }, [entries, currentFolderId])

  const historyItems = useMemo<ManagerImage[]>(() => {
    const list: ManagerImage[] = []
    for (const entry of historyEntries) {
      entry.images.forEach((image, index) => {
        const meta = [entry.model, `${index + 1}/${entry.images.length}`].filter(part => part !== '').join(' · ')
        list.push({
          key: `h:${entry.id}:${index}`,
          source: 'history',
          url: image.url,
          mime: image.mime,
          ...image.width === undefined ? {} : { width: image.width },
          ...image.height === undefined ? {} : { height: image.height },
          prompt: entry.title || entry.prompt || tt('canvas.untitledWork'),
          model: entry.model,
          meta,
          entry,
          imageIndex: index,
        })
      })
    }
    return list
  }, [historyEntries])

  const temporaryItems = useMemo<ManagerImage[]>(() => tempItems.map(temp => ({
    key: `t:${temp.id}`,
    source: 'temp',
    url: temp.url,
    mime: temp.mime,
    width: temp.width,
    height: temp.height,
    prompt: temp.name || tt('canvas.imageManager.uploadedImage'),
    model: '',
    meta: `${temp.width}×${temp.height}`,
    temp,
  })), [tempItems])

  const visibleItems = tab === 'gallery' ? galleryItems : tab === 'history' ? historyItems : temporaryItems
  const selectedItems = useMemo(() => visibleItems.filter(item => selected.has(item.key)), [visibleItems, selected])
  /** Right-clicking an already selected card keeps the multi-selection; otherwise it targets that card alone. */
  const contextSelection = contextMenu === null ? [] : selected.has(contextMenu.item.key) ? selectedItems : [contextMenu.item]

  const resetTransient = (): void => {
    setSelected(new Set())
    setError(null)
    setRenamingImageKey(null)
    setFooterDestinationOpen(false)
  }

  const switchTab = (next: ManagerTab): void => {
    if (busy || next === tab) return
    setTab(next)
    resetTransient()
  }

  const toggleSelected = (key: string): void => {
    setFooterDestinationOpen(false)
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectAllVisible = (): void => {
    setFooterDestinationOpen(false)
    setSelected(previous => {
      if (previous.size === visibleItems.length) return new Set()
      return new Set(visibleItems.map(item => item.key))
    })
  }

  const openFolder = (id: string | null): void => {
    if (renamingFolderId !== null || renamingImageKey !== null) return
    setCurrentFolderId(id)
    setSelected(new Set())
  }

  const toggleFolderExpanded = (id: string): void => {
    setCollapsedFolders(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const createFolder = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const siblings = childrenOf(currentFolderId)
      const base = tt('canvas.imageManager.newFolder')
      let name = base
      let suffix = 2
      while (siblings.some(folder => folder.name.toLowerCase() === name.toLowerCase())) {
        name = `${base} ${suffix}`
        suffix += 1
      }
      const result = await api.galleryUpdateFolders({ action: 'create', name, parentId: currentFolderId })
      setGalleryContents({ entries: result.entries, folders: result.folders })
      const created = result.folder ?? result.folders.find(folder => !folders.some(existing => existing.id === folder.id))
      if (created !== undefined) {
        setCollapsedFolders(previous => {
          const next = new Set(previous)
          let ancestor: string | undefined = currentFolderId ?? undefined
          while (ancestor !== undefined) {
            next.delete(ancestor)
            ancestor = folders.find(folder => folder.id === ancestor)?.parentId
          }
          next.delete(created.id)
          return next
        })
        setRenamingFolderId(created.id)
      }
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const commitFolderRename = async (folderId: string, name: string): Promise<void> => {
    setRenamingFolderId(null)
    const trimmed = name.trim()
    const original = folderById.get(folderId)?.name ?? ''
    if (trimmed === '' || trimmed === original) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.galleryUpdateFolders({ action: 'rename', folderId, name: trimmed })
      setGalleryContents({ entries: result.entries, folders: result.folders })
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const commitImageRename = async (item: ManagerImage, name: string): Promise<void> => {
    if (item.source !== 'gallery' || item.entry === undefined || item.imageIndex === undefined) return
    const title = name.trim()
    if (title === '' || title === item.prompt) {
      setRenamingImageKey(null)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api.galleryRenameImage(item.entry.id, item.imageIndex, title)
      setGalleryContents(result)
      setRenamingImageKey(null)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const askDeleteImages = (items: ManagerImage[]): void => {
    if (items.length === 0 || busy) return
    setConfirmDialog({ kind: 'images', items })
  }

  const askDeleteFolder = (folder: GalleryFolder): void => {
    if (busy) return
    setConfirmDialog({ kind: 'folder', folder })
  }

  const runDelete = async (): Promise<void> => {
    const pending = confirmDialog
    if (pending === null) return
    setConfirmDialog(null)
    setBusy(true)
    setError(null)
    try {
      if (pending.kind === 'folder') {
        const parentId = pending.folder.parentId ?? null
        const result = await api.galleryUpdateFolders({ action: 'remove', folderId: pending.folder.id })
        setGalleryContents({ entries: result.entries, folders: result.folders })
        if (currentFolderId === pending.folder.id) setCurrentFolderId(parentId)
        if (renamingFolderId === pending.folder.id) setRenamingFolderId(null)
      } else if (pending.items[0]?.source === 'gallery') {
        const refs: GalleryImageRef[] = pending.items.flatMap(item => item.entry === undefined || item.imageIndex === undefined ? [] : [{ entryId: item.entry.id, imageIndex: item.imageIndex }])
        if (refs.length > 0) setGalleryContents(await api.galleryRemoveImages(refs))
      } else if (pending.items[0]?.source === 'history') {
        const refs: GalleryImageRef[] = pending.items.flatMap(item => item.entry === undefined || item.imageIndex === undefined ? [] : [{ entryId: item.entry.id, imageIndex: item.imageIndex }])
        if (refs.length > 0) setHistoryEntries(await api.historyRemoveImages(refs))
      } else if (pending.items[0]?.source === 'temp') {
        const ids = pending.items.flatMap(item => item.temp === undefined ? [] : [item.temp.id])
        if (ids.length > 0) setTempItems(await api.tempUploadRemove(ids))
      }
      setSelected(new Set())
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const openMoveDialog = (items: ManagerImage[]): void => {
    if (items.length === 0 || busy) return
    setError(null)
    setMoveExpanded(new Set())
    setSelectedMoveTarget(null)
    setMoveDialog({ source: items[0]!.source, items })
  }

  const toggleMoveFolderExpanded = (folderId: string): void => {
    setMoveExpanded(previous => {
      const next = new Set(previous)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }

  const folderPathText = (folderId: string | null): string => {
    if (folderId === null) return tt('canvas.imageManager.rootFolder')
    const names: string[] = []
    const seen = new Set<string>()
    let id: string | null = folderId
    while (id !== null && !seen.has(id)) {
      seen.add(id)
      const folder = folderById.get(id)
      if (folder === undefined) break
      names.unshift(folder.name)
      id = folder.parentId ?? null
    }
    return [tt('canvas.imageManager.rootFolder'), ...names].join(' / ')
  }

  const moveImagesToFolder = async (targetFolderId: string | null): Promise<void> => {
    const dialog = moveDialog
    if (dialog === null || busy) return
    setBusy(true)
    setError(null)
    try {
      if (dialog.source === 'gallery') {
        const refs: GalleryImageRef[] = dialog.items.flatMap(item => item.entry === undefined || item.imageIndex === undefined ? [] : [{ entryId: item.entry.id, imageIndex: item.imageIndex }])
        if (refs.length > 0) setGalleryContents(await api.galleryMoveImages(refs, targetFolderId))
      } else if (dialog.source === 'temp') {
        const movedIds: string[] = []
        for (const item of dialog.items) {
          const temp = item.temp
          if (temp === undefined) continue
          const loaded = await fetchImageData(item.url, item.mime)
          const input: HistoryEntryInput = {
            id: randomId('upload'),
            createdAt: temp.createdAt,
            mode: 'text',
            model: '',
            prompt: temp.name || tt('canvas.imageManager.uploadedImage'),
            size: 'auto',
            quality: 'auto',
            detail: '',
            n: 1,
            images: [{ b64: loaded.b64, mime: loaded.mime }],
          }
          await api.galleryAppend(input, { folderId: targetFolderId, tags: [] })
          movedIds.push(temp.id)
        }
        if (movedIds.length > 0) setTempItems(await api.tempUploadRemove(movedIds))
        setGalleryContents(await api.galleryContents())
      } else {
        // History is the generation log: saving a copy into the library must
        // leave the original record and image untouched in history.
        for (const item of dialog.items) {
          const entry = item.entry
          if (entry === undefined || item.imageIndex === undefined) continue
          const loaded = await fetchImageData(item.url, item.mime)
          const input: HistoryEntryInput = {
            id: randomId('history-save'),
            createdAt: entry.createdAt,
            mode: entry.mode,
            model: entry.model,
            prompt: entry.prompt,
            size: entry.size,
            quality: entry.quality,
            detail: entry.detail,
            n: 1,
            images: [{ b64: loaded.b64, mime: loaded.mime }],
            ...entry.channelId === undefined ? {} : { channelId: entry.channelId },
            ...entry.channel === undefined ? {} : { channel: entry.channel },
          }
          await api.galleryAppend(input, { folderId: targetFolderId, tags: [] })
        }
        setGalleryContents(await api.galleryContents())
      }
      setSelected(new Set())
      setMoveDialog(null)
    } catch (caught) {
      setError(errorMessage(caught))
      // A partial move may have appended some images before failing; resync
      // from the host so the UI never hides files that still exist.
      try {
        const [gallery, history, temp] = await Promise.all([api.galleryContents(), api.historyList(), api.tempUploadList()])
        setGalleryContents(gallery)
        setHistoryEntries(history)
        setTempItems(temp)
      } catch { /* keep the current view */ }
    } finally {
      setBusy(false)
    }
  }

  /** Gallery/history images are imported by the host; temp uploads are durable
   *  canvas assets only after this copy. Original gallery files stay untouched. */
  const importItemsAsAssets = async (items: ManagerImage[]): Promise<CanvasAssetRef[]> => {
    const assets: CanvasAssetRef[] = []
    for (const item of items) {
      if (item.source === 'temp' && item.temp !== undefined) {
        const loaded = await fetchImageData(item.url, item.mime)
        const size = item.width !== undefined && item.height !== undefined && item.width > 0 && item.height > 0
          ? { width: item.width, height: item.height }
          : await readImageSize(item.url).catch(() => ({ width: 1024, height: 1024 }))
        const imported = await api.canvasUpload(`data:${loaded.mime};base64,${loaded.b64}`, size.width, size.height, {
          origin: 'upload',
          originId: item.temp.name || item.prompt,
        })
        // Carry a human-readable layer label without touching the immutable asset bytes.
        assets.push({ ...imported, name: (item.temp.name || item.prompt).trim().slice(0, 200) })
      } else if (item.entry !== undefined && item.imageIndex !== undefined && item.source !== 'temp') {
        const size = item.width !== undefined && item.height !== undefined && item.width > 0 && item.height > 0
          ? { width: item.width, height: item.height }
          : await readImageSize(item.url).catch(() => ({ width: 1024, height: 1024 }))
        const imported = await api.canvasImport(item.source === 'history' ? 'history' : 'gallery', item.entry.id, item.imageIndex, size.width, size.height)
        assets.push({ ...imported, name: (item.prompt || item.entry.model || '').trim().slice(0, 200) })
      }
    }
    return assets
  }

  /** Only records that point at a concrete gallery/history/temp image can be imported. */
  const importableItems = (items: ManagerImage[]): ManagerImage[] => items.filter(item => item.source === 'temp'
    ? item.temp !== undefined
    : item.entry !== undefined && item.imageIndex !== undefined)

  const addSelectedToCanvas = async (): Promise<void> => {
    if (busy || selectedItems.length === 0) return
    const items = importableItems(selectedItems)
    if (items.length === 0) return
    setBusy(true)
    setError(null)
    setFooterDestinationOpen(false)
    try {
      const assets = await importItemsAsAssets(items)
      if (assets.length > 0) await props.onAssets(assets)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  /** Send chosen images to a registered destination (for example a workbench). */
  const sendItemsToDestination = async (items: ManagerImage[], destination: ImageManagerDestination): Promise<void> => {
    if (busy) return
    const importable = importableItems(items)
    if (importable.length === 0) return
    setBusy(true)
    setError(null)
    setContextMenu(null)
    setContextDestinationOpen(false)
    setFooterDestinationOpen(false)
    try {
      const assets = await importItemsAsAssets(importable)
      if (assets.length > 0) await destination.onSelect(assets)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const uploadFiles = (files: File[]): void => {
    const images = files.filter(file => file.type.startsWith('image/'))
    if (images.length === 0 || busy) return
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        let latest = tempItems
        for (const file of images) {
          const dataUrl = await fileToDataUrl(file)
          const size = await readImageSize(dataUrl)
          latest = await api.tempUpload(dataUrl, file.name, size.width, size.height)
        }
        setTempItems(latest)
        setSelected(new Set())
      } catch (caught) {
        setError(tt('canvas.imageManager.uploadFailed', { message: errorMessage(caught) }))
        setTempItems(await api.tempUploadList().catch(() => tempItems))
      } finally {
        setBusy(false)
      }
    })()
  }

  const renderFolderBranch = (parentId: string | null, depth: number): ReactNode => childrenOf(parentId).map(folder => {
    const children = childrenOf(folder.id)
    const expanded = !collapsedFolders.has(folder.id)
    const renaming = renamingFolderId === folder.id
    const isCurrent = currentFolderId === folder.id
    return <div key={folder.id} className={css.folderBranch}>
      <div className={css.folderRow} data-current={isCurrent ? '' : undefined} style={{ paddingLeft: 6 + depth * 14 }}>
        {children.length > 0
          ? <button
              type="button"
              className={css.folderChevron}
              aria-label={expanded ? tt('canvas.imageManager.collapseFolder') : tt('canvas.imageManager.expandFolder')}
              onClick={() => { toggleFolderExpanded(folder.id) }}
            >{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
          : <span className={css.folderChevronSpacer} aria-hidden="true" />}
        <button
          type="button"
          className={css.folderRowMain}
          title={folder.name}
          onClick={() => { if (!renaming) openFolder(folder.id) }}
        >
          {renaming
            ? <FolderNameEditor
                initial={folder.name}
                onCommit={name => { void commitFolderRename(folder.id, name) }}
                onCancel={() => { setRenamingFolderId(null) }}
              />
            : <>
                {isCurrent ? <FolderOpen size={14} strokeWidth={1.7} aria-hidden="true" /> : <Folder size={14} strokeWidth={1.7} aria-hidden="true" />}
                <span className={css.folderRowName}>{folder.name}</span>
              </>}
        </button>
        {!renaming ? <span className={css.folderRowActions}>
          <button
            type="button"
            title={tt('canvas.imageManager.renameFolder')}
            aria-label={tt('canvas.imageManager.renameFolder')}
            disabled={busy}
            onClick={event => { event.stopPropagation(); setRenamingFolderId(folder.id) }}
          ><Pencil size={12} /></button>
          <button
            type="button"
            title={tt('canvas.imageManager.deleteFolder')}
            aria-label={tt('canvas.imageManager.deleteFolder')}
            disabled={busy}
            onClick={event => { event.stopPropagation(); askDeleteFolder(folder) }}
          ><Trash2 size={12} /></button>
        </span> : null}
      </div>
      {expanded && children.length > 0 ? renderFolderBranch(folder.id, depth + 1) : null}
    </div>
  })

  const renderMoveFolderBranch = (parentId: string | null, depth: number): ReactNode => childrenOf(parentId).map(folder => {
    const children = childrenOf(folder.id)
    const expanded = moveExpanded.has(folder.id)
    const selected = selectedMoveTarget?.folderId === folder.id
    return <div key={folder.id} className={css.moveBranch}>
      <div
        className={css.moveDestinationRow}
        data-selected={selected ? '' : undefined}
        style={{ paddingLeft: 4 + depth * 16 }}
      >
        {children.length > 0
          ? <button
              type="button"
              className={css.moveChevron}
              aria-label={expanded ? tt('canvas.imageManager.collapseFolder') : tt('canvas.imageManager.expandFolder')}
              title={expanded ? tt('canvas.imageManager.collapseFolder') : tt('canvas.imageManager.expandFolder')}
              onClick={() => { toggleMoveFolderExpanded(folder.id) }}
            >{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>
          : <span className={css.moveChevronSpacer} aria-hidden="true" />}
        <button
          type="button"
          className={css.moveDestination}
          title={folderPathText(folder.id)}
          disabled={busy}
          onClick={() => { setSelectedMoveTarget({ folderId: folder.id }) }}
        >
          {expanded && children.length > 0 ? <FolderOpen size={14} strokeWidth={1.7} aria-hidden="true" /> : <Folder size={14} strokeWidth={1.7} aria-hidden="true" />}
          <span>{folder.name}</span>
        </button>
      </div>
      {expanded && children.length > 0 ? renderMoveFolderBranch(folder.id, depth + 1) : null}
    </div>
  })

  const card = (item: ManagerImage): React.JSX.Element => {
    const isSelected = selected.has(item.key)
    const renaming = item.source === 'gallery' && item.entry !== undefined && renamingImageKey === item.key
    return <div
      key={item.key}
      className={css.pickerCard}
      role="option"
      aria-selected={isSelected}
      tabIndex={0}
      data-selected={isSelected ? '' : undefined}
      onClick={() => { toggleSelected(item.key) }}
      onDoubleClick={event => {
        if (event.target instanceof Element && event.target.closest('button') !== null) return
        event.preventDefault()
        event.stopPropagation()
        setContextMenu(null)
        setPreviewItem(item)
      }}
      onContextMenu={event => {
        if (event.target instanceof Element && event.target.closest('button') !== null) return
        event.preventDefault()
        event.stopPropagation()
        setContextDestinationOpen(false)
        setFooterDestinationOpen(false)
        setContextMenu({ item, x: event.clientX, y: event.clientY })
      }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggleSelected(item.key)
        }
      }}
    >
      <span className={css.pickerCardMark} aria-hidden="true">{isSelected ? <span className={css.pickerCardMarkDot} /> : null}</span>
      <div className={css.pickerCardQuick}>
        {item.source === 'gallery' && item.entry !== undefined ? <button
          type="button"
          title={tt('canvas.imageManager.renameImage')}
          aria-label={tt('canvas.imageManager.renameImage')}
          disabled={busy}
          onClick={event => { event.stopPropagation(); setContextMenu(null); setRenamingImageKey(item.key) }}
        ><Pencil size={12} strokeWidth={1.9} /></button> : null}
        <button
          type="button"
          title={item.source === 'history' ? tt('canvas.imageManager.saveToLibrary') : tt('canvas.imageManager.moveTo')}
          aria-label={item.source === 'history' ? tt('canvas.imageManager.saveToLibrary') : tt('canvas.imageManager.moveTo')}
          disabled={busy}
          onClick={event => { event.stopPropagation(); openMoveDialog([item]) }}
        ><FolderOpen size={12} strokeWidth={1.9} /></button>
        <button
          type="button"
          className={css.pickerCardDanger}
          title={tt('canvas.imageManager.delete')}
          aria-label={tt('canvas.imageManager.delete')}
          disabled={busy}
          onClick={event => { event.stopPropagation(); askDeleteImages([item]) }}
        ><Trash2 size={12} strokeWidth={1.9} /></button>
      </div>
      <ThumbnailImage item={item} />
      {renaming
        ? <ImageNameEditor
            initial={item.prompt}
            onCommit={name => { void commitImageRename(item, name) }}
            onCancel={() => { setRenamingImageKey(null) }}
          />
        : <span className={css.pickerCardPrompt} title={item.prompt}>{item.prompt}</span>}
      {item.meta !== '' ? <small>{item.meta}</small> : null}
    </div>
  }

  const confirmMessage = confirmDialog === null
    ? ''
    : confirmDialog.kind === 'folder'
      ? tt('canvas.imageManager.confirmDeleteFolder', { name: confirmDialog.folder.name })
      : tt('canvas.imageManager.confirmDeleteImages', { count: confirmDialog.items.length })

  const selectedCount = selectedItems.length
  const moveTitle = moveDialog === null
    ? ''
    : moveDialog.source === 'history'
      ? tt('canvas.imageManager.saveTitle', { count: moveDialog.items.length })
      : tt('canvas.imageManager.moveTitle', { count: moveDialog.items.length })

  return <div className={css.modalBackdrop} role="dialog" aria-modal="true" aria-label={tt('canvas.imageManager.title')} data-canvas-no-zoom="">
    <section className={`${css.picker} ${css.imageManagerPicker}`}>
      <header className={css.pickerHeader}>
        <strong>{tt('canvas.imageManager.title')}</strong>
        <button type="button" aria-label={tt('canvas.close')} title={tt('canvas.close')} onClick={props.onClose}>×</button>
      </header>
      <nav className={css.pickerTabs} role="tablist">
        {(['gallery', 'upload', 'history'] as const).map(item => <button
          key={item}
          type="button"
          role="tab"
          aria-selected={tab === item}
          data-active={tab === item ? '' : undefined}
          onClick={() => { switchTab(item) }}
        >{item === 'gallery' ? tt('canvas.imageManager.tabGallery') : item === 'upload' ? tt('canvas.imageManager.tabUpload') : tt('canvas.imageManager.tabHistory')}</button>)}
      </nav>
      {error !== null ? <div className={css.managerError} role="alert">
        <span>{error}</span>
        <button type="button" aria-label={tt('canvas.imageManager.dismiss')} onClick={() => { setError(null) }}><X size={12} /></button>
      </div> : null}
      <div className={css.pickerBody}>
        {loading
          ? <div className={css.managerEmpty}>{tt('canvas.imageManager.loading')}</div>
          : tab === 'gallery'
            ? <div className={css.managerLayout}>
                <aside className={css.folderTree} aria-label={tt('canvas.imageManager.folderTree')}>
                  <button
                    type="button"
                    className={css.folderRoot}
                    data-active={currentFolderId === null ? '' : undefined}
                    onClick={() => { openFolder(null) }}
                  >
                    <ImageIcon size={14} strokeWidth={1.7} aria-hidden="true" />
                    <span>{tt('canvas.imageManager.rootFolder')}</span>
                    <small>{entries.filter(entry => (entry.folderId ?? null) === null).reduce((total, entry) => total + entry.images.length, 0)}</small>
                  </button>
                  <div className={css.folderTreeList} role="tree" aria-label={tt('canvas.imageManager.folderTree')}>
                    {renderFolderBranch(null, 0)}
                  </div>
                </aside>
                <div className={css.managerMain}>
                  <div className={css.managerToolbar}>
                    <nav className={css.managerBreadcrumb} aria-label={tt('canvas.imageManager.breadcrumb')}>
                      <button type="button" onClick={() => { openFolder(null) }}>{tt('canvas.imageManager.rootFolder')}</button>
                      {currentPath.map(folder => <span key={folder.id} className={css.breadcrumbSegment}>
                        <ChevronRight size={12} aria-hidden="true" />
                        <button type="button" onClick={() => { openFolder(folder.id) }}>{folder.name}</button>
                      </span>)}
                    </nav>
                    <button type="button" className={css.managerNewFolder} disabled={busy} onClick={() => { void createFolder() }}>
                      <FolderPlus size={14} strokeWidth={1.8} aria-hidden="true" />
                      {tt('canvas.imageManager.newFolder')}
                    </button>
                  </div>
                  <div className={css.managerImagesScroll}>
                    {galleryItems.length === 0
                      ? <div className={css.managerEmpty}>{tt('canvas.imageManager.emptyFolder')}</div>
                      : <div className={css.pickerGrid} role="listbox" aria-multiselectable="true">{galleryItems.map(card)}</div>}
                  </div>
                </div>
              </div>
            : tab === 'upload'
              ? <div className={css.managerTabScroll}>
                  <label
                    className={css.uploadBox}
                    onDragOver={event => { event.preventDefault() }}
                    onDrop={event => {
                      event.preventDefault()
                      const files = [...(event.dataTransfer.files ?? [])]
                      uploadFiles(files)
                    }}
                  >
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      multiple
                      hidden
                      disabled={busy}
                      onChange={event => {
                        const files = [...(event.target.files ?? [])]
                        event.target.value = ''
                        uploadFiles(files)
                      }}
                    />
                    <span className={css.uploadIcon}><Upload size={22} strokeWidth={1.5} /></span>
                    <strong>{tt('canvas.imageManager.uploadHint')}</strong>
                    <small>{tt('canvas.imageManager.uploadSub')}</small>
                  </label>
                  <div className={css.managerSectionHead}>
                    <span>{tt('canvas.imageManager.tempArea')}</span>
                    <small>{tt('canvas.imageManager.tempHint')}</small>
                  </div>
                  {temporaryItems.length === 0
                    ? <div className={css.managerEmpty}>{tt('canvas.imageManager.emptyTemp')}</div>
                    : <div className={css.pickerGrid} role="listbox" aria-multiselectable="true">{temporaryItems.map(card)}</div>}
                </div>
              : <div className={css.managerTabScroll}>
                  {historyItems.length === 0
                    ? <div className={css.managerEmpty}>{tt('canvas.imageManager.emptyHistory')}</div>
                    : <div className={css.pickerGrid} role="listbox" aria-multiselectable="true">{historyItems.map(card)}</div>}
                </div>}
      </div>
      <footer className={css.managerFooter}>
        <button type="button" className={css.managerSelectAll} disabled={busy || visibleItems.length === 0} onClick={selectAllVisible}>
          {selectedCount === visibleItems.length && visibleItems.length > 0 ? tt('canvas.imageManager.clearSelection') : tt('canvas.imageManager.selectAll')}
        </button>
        <span className={css.managerFooterStatus}>
          {busy ? tt('canvas.imageManager.busy') : tt('canvas.imageManager.selected', { count: selectedCount })}
        </span>
        <div className={css.managerFooterActions}>
          <button
            type="button"
            className={css.managerButtonPrimary}
            disabled={busy || selectedCount === 0}
            onClick={() => { void addSelectedToCanvas() }}
          >{props.confirmLabel ?? tt('canvas.addToCanvas')}</button>
          {destinations.length > 0 ? <div className={css.imageManagerAddTo}>
            <button
              type="button"
              className={css.managerButton}
              aria-haspopup="menu"
              aria-expanded={footerDestinationOpen}
              disabled={busy || selectedCount === 0}
              onClick={() => { setFooterDestinationOpen(open => !open) }}
            >{tt('canvas.addTo')}<ChevronDown size={13} aria-hidden="true" /></button>
            {footerDestinationOpen ? <div className={css.imageManagerAddToMenu} role="menu" aria-label={tt('canvas.addTo')}>
              {destinations.map(destination => <button
                key={destination.id}
                type="button"
                role="menuitem"
                onClick={() => { void sendItemsToDestination(selectedItems, destination) }}
              ><Layers size={14} strokeWidth={1.7} aria-hidden="true" />{destination.label}</button>)}
            </div> : null}
          </div> : null}
          <button
            type="button"
            className={css.managerButton}
            disabled={busy || selectedCount === 0}
            onClick={() => { setFooterDestinationOpen(false); openMoveDialog(selectedItems) }}
          >{tab === 'gallery' ? tt('canvas.imageManager.moveTo') : tab === 'history' ? tt('canvas.imageManager.saveToLibrary') : tt('canvas.imageManager.moveToLibrary')}</button>
          <button
            type="button"
            className={`${css.managerButton} ${css.managerButtonDanger}`}
            disabled={busy || selectedCount === 0}
            onClick={() => { setFooterDestinationOpen(false); askDeleteImages(selectedItems) }}
          >{tt('canvas.imageManager.delete')}{selectedCount > 0 ? ` (${selectedCount})` : ''}</button>
        </div>
      </footer>

      {moveDialog !== null ? <div className={css.managerDialogOverlay} onPointerDown={() => { if (!busy) setMoveDialog(null) }}>
        <div className={css.managerDialog} role="dialog" aria-modal="true" aria-label={moveTitle} onPointerDown={event => { event.stopPropagation() }}>
          <header className={css.managerDialogHeader}>
            <strong>{moveTitle}</strong>
            <button type="button" aria-label={tt('canvas.close')} title={tt('canvas.close')} disabled={busy} onClick={() => { setMoveDialog(null) }}><X size={14} /></button>
          </header>
          <div className={css.moveDestinations}>
            <div
              className={css.moveDestinationRow}
              data-selected={selectedMoveTarget !== null && selectedMoveTarget.folderId === null ? '' : undefined}
              style={{ paddingLeft: 4 }}
            >
              <span className={css.moveChevronSpacer} aria-hidden="true" />
              <button
                type="button"
                className={css.moveDestination}
                disabled={busy}
                onClick={() => { setSelectedMoveTarget({ folderId: null }) }}
              >
                <FolderOpen size={14} strokeWidth={1.7} aria-hidden="true" />
                <span>{tt('canvas.imageManager.moveRoot')}</span>
              </button>
            </div>
            {renderMoveFolderBranch(null, 0)}
            {folderOptions.length === 0 ? <p className={css.managerDialogHint}>{tt('canvas.imageManager.moveEmpty')}</p> : null}
          </div>
          <footer className={css.managerDialogFooter}>
            <span className={css.managerDialogSelection}>
              {selectedMoveTarget === null
                ? tt('canvas.imageManager.movePick')
                : tt('canvas.imageManager.moveTarget', { path: folderPathText(selectedMoveTarget.folderId) })}
            </span>
            <button type="button" className={css.managerButton} disabled={busy} onClick={() => { setMoveDialog(null) }}>{tt('canvas.imageManager.cancel')}</button>
            <button
              type="button"
              className={`${css.managerButton} ${css.managerButtonPrimary}`}
              disabled={busy || selectedMoveTarget === null}
              onClick={() => { if (selectedMoveTarget !== null) void moveImagesToFolder(selectedMoveTarget.folderId) }}
            >{moveDialog.source === 'gallery' ? tt('canvas.imageManager.confirmMove') : moveDialog.source === 'history' ? tt('canvas.imageManager.confirmSave') : tt('canvas.imageManager.confirmAdd')}</button>
          </footer>
        </div>
      </div> : null}

      {confirmDialog !== null ? <div className={css.managerDialogOverlay} onPointerDown={() => { if (!busy) setConfirmDialog(null) }}>
        <div className={`${css.managerDialog} ${css.managerConfirmDialog}`} role="alertdialog" aria-modal="true" aria-label={tt('canvas.imageManager.confirmDeleteTitle')} onPointerDown={event => { event.stopPropagation() }}>
          <header className={css.managerDialogHeader}>
            <strong>{tt('canvas.imageManager.confirmDeleteTitle')}</strong>
            <button type="button" aria-label={tt('canvas.close')} title={tt('canvas.close')} disabled={busy} onClick={() => { setConfirmDialog(null) }}><X size={14} /></button>
          </header>
          <p className={css.managerConfirmText}>{confirmMessage}</p>
          <footer className={css.managerDialogFooter}>
            <button type="button" className={css.managerButton} disabled={busy} onClick={() => { setConfirmDialog(null) }}>{tt('canvas.imageManager.cancel')}</button>
            <button type="button" className={`${css.managerButton} ${css.managerButtonDanger}`} disabled={busy} onClick={() => { void runDelete() }}>{tt('canvas.imageManager.delete')}</button>
          </footer>
        </div>
      </div> : null}
    </section>

    {contextMenu !== null ? createPortal(<>
      <div
        className={css.imageManagerContextScrim}
        onPointerDown={() => { setContextMenu(null); setContextDestinationOpen(false) }}
        onContextMenu={event => { event.preventDefault(); setContextMenu(null); setContextDestinationOpen(false) }}
      />
      <div
        className={css.imageManagerContextMenu}
        style={{
          left: Math.max(8, Math.min(contextMenu.x, (globalThis.innerWidth || 1024) - 196)),
          top: Math.max(8, Math.min(contextMenu.y, (globalThis.innerHeight || 768) - 224)),
        }}
        role="menu"
        aria-label={tt('canvas.imageManager.imageActions')}
        onPointerDown={event => { event.stopPropagation() }}
      >
        {contextMenu.item.source === 'gallery' && contextMenu.item.entry !== undefined ? <button type="button" role="menuitem" onClick={() => { const item = contextMenu.item; setContextMenu(null); setRenamingImageKey(item.key) }}>
          <Pencil size={14} strokeWidth={1.7} aria-hidden="true" />{tt('canvas.imageManager.renameImage')}
        </button> : null}
        <button type="button" role="menuitem" onClick={() => { const item = contextMenu.item; setContextMenu(null); setPreviewItem(item) }}>
          <Eye size={14} strokeWidth={1.7} aria-hidden="true" />{tt('canvas.imageManager.viewImage')}
        </button>
        {destinations.length > 0 ? <div className={css.imageManagerContextGroup}>
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={contextDestinationOpen}
            onClick={() => { setContextDestinationOpen(open => !open) }}
          >
            <Layers size={14} strokeWidth={1.7} aria-hidden="true" />{tt('canvas.addTo')}
            <ChevronRight size={13} className={css.imageManagerContextMore} aria-hidden="true" />
          </button>
          {contextDestinationOpen ? <div className={css.imageManagerContextSubmenu} role="menu" aria-label={tt('canvas.addTo')}>
            {destinations.map(destination => <button
              key={destination.id}
              type="button"
              role="menuitem"
              disabled={busy}
              onClick={() => { void sendItemsToDestination(contextSelection, destination) }}
            >{destination.label}</button>)}
          </div> : null}
        </div> : null}
        <button type="button" role="menuitem" onClick={() => { const item = contextMenu.item; setContextMenu(null); openMoveDialog([item]) }}>
          <FolderOpen size={14} strokeWidth={1.7} aria-hidden="true" />{contextMenu.item.source === 'history' ? tt('canvas.imageManager.saveToLibrary') : tt('canvas.imageManager.moveTo')}
        </button>
        <button type="button" role="menuitem" className={css.imageManagerContextDanger} onClick={() => { const item = contextMenu.item; setContextMenu(null); askDeleteImages([item]) }}>
          <Trash2 size={14} strokeWidth={1.7} aria-hidden="true" />{tt('canvas.imageManager.delete')}
        </button>
      </div>
    </>, globalThis.document.body) : null}

    {previewItem !== null ? createPortal(<div
      className={css.imageManagerPreviewOverlay}
      role="dialog"
      aria-modal="true"
      aria-label={previewItem.prompt}
      onPointerDown={() => { setPreviewItem(null) }}
      onContextMenu={event => { event.preventDefault() }}
    >
      <div className={css.imageManagerPreviewPanel} onPointerDown={event => { event.stopPropagation() }}>
        <header className={css.imageManagerPreviewHeader}>
          <strong title={previewItem.prompt}>{previewItem.prompt}</strong>
          <div className={css.imageManagerPreviewTools}>
            <span className={css.imageManagerPreviewZoomHint}>{tt('canvas.imageManager.zoomHint')}</span>
            <button type="button" aria-label={tt('canvas.imageManager.zoomOut')} title={tt('canvas.imageManager.zoomOut')} onClick={() => { zoomPreviewBy(1 / 1.2) }}>−</button>
            <button type="button" className={css.imageManagerPreviewZoomValue} title={tt('canvas.imageManager.zoomReset')} aria-label={tt('canvas.imageManager.zoomReset')} onClick={() => { setPreviewView({ scale: 1, x: 0, y: 0 }) }}>{Math.round(previewView.scale * 100)}%</button>
            <button type="button" aria-label={tt('canvas.imageManager.zoomIn')} title={tt('canvas.imageManager.zoomIn')} onClick={() => { zoomPreviewBy(1.2) }}>+</button>
          </div>
          <button type="button" aria-label={tt('canvas.close')} title={tt('canvas.close')} onClick={() => { setPreviewItem(null) }}><X size={15} /></button>
        </header>
        <div
          ref={previewStageRef}
          className={css.imageManagerPreviewStage}
          data-zoomed={previewView.scale > 1 ? '' : undefined}
          onWheel={handlePreviewWheel}
          onPointerDown={beginPreviewDrag}
          onPointerMove={movePreviewDrag}
          onPointerUp={endPreviewDrag}
          onPointerCancel={endPreviewDrag}
        >
          <img
            src={previewItem.url}
            alt={previewItem.prompt}
            draggable={false}
            style={{ transform: `translate(${previewView.x}px, ${previewView.y}px) scale(${previewView.scale})` }}
          />
        </div>
        <footer className={css.imageManagerPreviewFooter}>
          <div className={css.imageManagerPreviewMeta}>{previewItem.meta}</div>
          {previewItem.source !== 'temp' ? <p className={css.imageManagerPreviewPrompt}>{previewItem.prompt}</p> : null}
        </footer>
      </div>
    </div>, globalThis.document.body) : null}
  </div>
}
