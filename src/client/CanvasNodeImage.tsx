/**
 * Canvas node image renderer with bounded-memory thumbnails.
 *
 * Large canvases hold dozens of multi-megapixel images. Thumbnail work is kept
 * off the main thread in a small Web Worker (fetch -> createImageBitmap ->
 * OffscreenCanvas WebP), persisted in IndexedDB by content-addressed asset URL,
 * and cached as object URLs in memory. Re-entering a canvas therefore only
 * mounts small cached thumbnails; zooming far enough in switches to the
 * original asset for detail. Browsers without Worker/OffscreenCanvas fall back
 * to the previous main-thread canvas path.
 */
import { useEffect, useRef, useState } from 'react'
import css from './canvas-workspace.module.css'

const THUMBNAIL_MAX_EDGE = 512
const FULL_IMAGE_THRESHOLD_PX = 560
const THUMBNAIL_CACHE_LIMIT = 800
const MAX_CONCURRENT_DECODES = 2
const THUMB_DB_NAME = `dsh-canvas-thumbnails-v1-${THUMBNAIL_MAX_EDGE}`
const THUMB_STORE = 'thumbs'
const WORKER_TIMEOUT_MS = 25_000

interface ThumbnailResult {
  blob?: Blob
  smallOriginal?: boolean
}

const thumbnailCache = new Map<string, string>()
const pendingThumbnails = new Map<string, Promise<string | undefined>>()
const decodeQueue: Array<() => void> = []
let activeDecodes = 0

function pumpDecodeQueue(): void {
  while (activeDecodes < MAX_CONCURRENT_DECODES && decodeQueue.length > 0) {
    const start = decodeQueue.shift()
    if (start === undefined) return
    activeDecodes += 1
    start()
  }
}

function acquireDecodeSlot(): Promise<void> {
  return new Promise(resolve => {
    decodeQueue.push(() => { resolve() })
    pumpDecodeQueue()
  })
}

function releaseDecodeSlot(): void {
  activeDecodes = Math.max(0, activeDecodes - 1)
  pumpDecodeQueue()
}

function rememberThumbnail(key: string, value: string): void {
  thumbnailCache.delete(key)
  thumbnailCache.set(key, value)
  if (thumbnailCache.size <= THUMBNAIL_CACHE_LIMIT) return
  const oldest = thumbnailCache.keys().next().value
  if (typeof oldest !== 'string' || oldest === key) return
  const oldValue = thumbnailCache.get(oldest)
  thumbnailCache.delete(oldest)
  // Small originals are cached as their own URL; only generated blob URLs are revoked.
  if (oldValue !== undefined && oldValue.startsWith('blob:')) URL.revokeObjectURL(oldValue)
}

// ---------------------------------------------------------- persisted cache

let thumbDbPromise: Promise<IDBDatabase | undefined> | undefined

function openThumbDb(): Promise<IDBDatabase | undefined> {
  if (thumbDbPromise !== undefined) return thumbDbPromise
  thumbDbPromise = new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(undefined)
        return
      }
      const request = indexedDB.open(THUMB_DB_NAME, 1)
      request.onupgradeneeded = () => {
        const database = request.result
        if (!database.objectStoreNames.contains(THUMB_STORE)) database.createObjectStore(THUMB_STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(undefined)
      request.onblocked = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
  return thumbDbPromise
}

async function readPersistedThumbnail(key: string): Promise<Blob | undefined> {
  const database = await openThumbDb()
  if (database === undefined) return undefined
  return await new Promise(resolve => {
    try {
      const request = database.transaction(THUMB_STORE, 'readonly').objectStore(THUMB_STORE).get(key)
      request.onsuccess = () => resolve(request.result instanceof Blob ? request.result : undefined)
      request.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

async function persistThumbnail(key: string, blob: Blob): Promise<void> {
  const database = await openThumbDb()
  if (database === undefined) return
  await new Promise<void>(resolve => {
    try {
      const transaction = database.transaction(THUMB_STORE, 'readwrite')
      transaction.objectStore(THUMB_STORE).put(blob, key)
      transaction.oncomplete = () => { resolve() }
      transaction.onerror = () => { resolve() }
      transaction.onabort = () => { resolve() }
    } catch {
      resolve()
    }
  })
}

// -------------------------------------------------------- off-main worker

const THUMBNAIL_WORKER_SOURCE = `
self.onmessage = async (event) => {
  const { id, url, maxEdge, quality } = event.data
  try {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
      self.postMessage({ id, unsupported: true })
      return
    }
    const response = await fetch(url, { credentials: 'same-origin' })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const source = await response.blob()
    const bitmap = await createImageBitmap(source)
    const maxDim = Math.max(bitmap.width, bitmap.height)
    if (maxDim <= maxEdge) {
      bitmap.close()
      self.postMessage({ id, smallOriginal: true })
      return
    }
    const scale = maxEdge / maxDim
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (context === null) {
      bitmap.close()
      throw new Error('2d context unavailable')
    }
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'medium'
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    if (typeof canvas.convertToBlob !== 'function') {
      self.postMessage({ id, unsupported: true })
      return
    }
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality })
    self.postMessage({ id, blob })
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
}
`

interface WorkerPending {
  resolve: (result: ThumbnailResult | undefined) => void
  timer: number
}

let thumbnailWorker: Worker | null | undefined
let nextWorkerRequest = 1
const workerPending = new Map<number, WorkerPending>()

function rejectPendingWorkerRequests(): void {
  for (const pending of workerPending.values()) {
    window.clearTimeout(pending.timer)
    pending.resolve(undefined)
  }
  workerPending.clear()
}

function getThumbnailWorker(): Worker | null {
  if (thumbnailWorker !== undefined) return thumbnailWorker
  try {
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL.createObjectURL !== 'function') {
      thumbnailWorker = null
      return null
    }
    const scriptUrl = URL.createObjectURL(new Blob([THUMBNAIL_WORKER_SOURCE], { type: 'text/javascript' }))
    const instance = new Worker(scriptUrl)
    instance.onmessage = (event: MessageEvent<{ id?: number; blob?: Blob; smallOriginal?: boolean; unsupported?: boolean; error?: string }>) => {
      const data = event.data
      if (typeof data?.id !== 'number') return
      const pending = workerPending.get(data.id)
      if (pending === undefined) return
      window.clearTimeout(pending.timer)
      workerPending.delete(data.id)
      if (data.unsupported === true || data.error !== undefined) pending.resolve(undefined)
      else if (data.smallOriginal === true) pending.resolve({ smallOriginal: true })
      else if (data.blob !== undefined) pending.resolve({ blob: data.blob })
      else pending.resolve(undefined)
    }
    instance.onerror = () => {
      rejectPendingWorkerRequests()
      try { instance.terminate() } catch { /* best effort */ }
      if (thumbnailWorker === instance) thumbnailWorker = null
    }
    instance.onmessageerror = () => {
      rejectPendingWorkerRequests()
      try { instance.terminate() } catch { /* best effort */ }
      if (thumbnailWorker === instance) thumbnailWorker = null
    }
    thumbnailWorker = instance
  } catch {
    thumbnailWorker = null
  }
  return thumbnailWorker
}

function buildThumbnailInWorker(url: string): Promise<ThumbnailResult | undefined> {
  const worker = getThumbnailWorker()
  if (worker === null) return Promise.resolve(undefined)
  return new Promise(resolve => {
    const id = nextWorkerRequest++
    const timer = window.setTimeout(() => {
      if (workerPending.delete(id)) resolve(undefined)
    }, WORKER_TIMEOUT_MS)
    workerPending.set(id, { resolve, timer })
    try {
      worker.postMessage({ id, url, maxEdge: THUMBNAIL_MAX_EDGE, quality: 0.82 })
    } catch {
      window.clearTimeout(timer)
      workerPending.delete(id)
      resolve(undefined)
    }
  })
}

// ------------------------------------------------ main-thread fallback path

function buildThumbnailOnMainThread(url: string): Promise<ThumbnailResult | undefined> {
  return new Promise(resolve => {
    const image = new Image()
    image.decoding = 'async'
    image.onerror = () => resolve(undefined)
    image.onload = () => {
      try {
        const sourceWidth = image.naturalWidth || 1
        const sourceHeight = image.naturalHeight || 1
        if (Math.max(sourceWidth, sourceHeight) <= THUMBNAIL_MAX_EDGE) {
          resolve({ smallOriginal: true })
          return
        }
        const scale = THUMBNAIL_MAX_EDGE / Math.max(sourceWidth, sourceHeight)
        const width = Math.max(1, Math.round(sourceWidth * scale))
        const height = Math.max(1, Math.round(sourceHeight * scale))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('thumbnail context unavailable')
        context.imageSmoothingEnabled = true
        context.imageSmoothingQuality = 'medium'
        context.drawImage(image, 0, 0, width, height)
        canvas.toBlob(blob => {
          resolve(blob === null ? undefined : { blob })
        }, 'image/webp', 0.82)
      } catch {
        resolve(undefined)
      }
    }
    image.src = url
  })
}

/** Resolve (or build) the cached thumbnail URL for one content-addressed asset. */
export function loadCanvasThumbnail(url: string): Promise<string | undefined> {
  const cached = thumbnailCache.get(url)
  if (cached !== undefined) {
    // Touch for LRU ordering.
    thumbnailCache.delete(url)
    thumbnailCache.set(url, cached)
    return Promise.resolve(cached)
  }
  const existing = pendingThumbnails.get(url)
  if (existing !== undefined) return existing
  const pending = (async () => {
    await acquireDecodeSlot()
    try {
      const again = thumbnailCache.get(url)
      if (again !== undefined) return again
      const cacheKey = `${THUMBNAIL_MAX_EDGE}:${url}`
      const persisted = await readPersistedThumbnail(cacheKey)
      if (persisted !== undefined) {
        const objectUrl = URL.createObjectURL(persisted)
        rememberThumbnail(url, objectUrl)
        return objectUrl
      }
      // Prefer a worker decode; a worker that is missing or fails falls back
      // to the main-thread path once (the original still displays if both fail).
      let built = await buildThumbnailInWorker(url)
      if (built === undefined) built = await buildThumbnailOnMainThread(url)
      if (built === undefined) return undefined
      if (built.smallOriginal === true) {
        rememberThumbnail(url, url)
        return url
      }
      if (built.blob === undefined) return undefined
      await persistThumbnail(cacheKey, built.blob)
      const objectUrl = URL.createObjectURL(built.blob)
      rememberThumbnail(url, objectUrl)
      return objectUrl
    } finally {
      releaseDecodeSlot()
    }
  })().finally(() => {
    pendingThumbnails.delete(url)
  })
  pendingThumbnails.set(url, pending)
  return pending
}

/** Test-only visibility into the module cache (not used by production UI). */
export function resetCanvasThumbnailCache(): void {
  for (const value of thumbnailCache.values()) {
    if (value.startsWith('blob:')) URL.revokeObjectURL(value)
  }
  thumbnailCache.clear()
  pendingThumbnails.clear()
}

export interface CanvasNodeImageProps {
  /** Original content-addressed asset URL. */
  url: string
  title: string
  /** i18n title for double-click preview. */
  previewTitle: string
  /** Node dimensions in world units. */
  worldWidth: number
  worldHeight: number
  /** Current canvas zoom scale. */
  zoom: number
}

export function CanvasNodeImage(props: CanvasNodeImageProps): React.JSX.Element {
  const { url, title, previewTitle, worldWidth, worldHeight, zoom } = props
  const holderRef = useRef<HTMLSpanElement | null>(null)
  const [thumbnail, setThumbnail] = useState<string | undefined>(() => thumbnailCache.get(url))
  const [failed, setFailed] = useState(false)
  const dpr = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1
  const displayedEdge = Math.max(worldWidth, worldHeight) * Math.max(0.01, zoom) * dpr
  const wantsFullImage = displayedEdge > FULL_IMAGE_THRESHOLD_PX

  useEffect(() => {
    setFailed(false)
    if (wantsFullImage) return
    const cached = thumbnailCache.get(url)
    if (cached !== undefined) {
      setThumbnail(cached)
      return
    }
    setThumbnail(undefined)
    let disposed = false
    let observer: IntersectionObserver | undefined
    const start = (): void => {
      void loadCanvasThumbnail(url).then(value => {
        if (disposed) return
        if (value === undefined) setFailed(true)
        else setThumbnail(value)
      }).catch(() => {
        if (!disposed) setFailed(true)
      })
    }
    if (typeof IntersectionObserver !== 'function') {
      start()
    } else {
      const holder = holderRef.current
      if (holder === null) {
        start()
      } else {
        observer = new IntersectionObserver(entries => {
          if (!entries.some(entry => entry.isIntersecting)) return
          observer?.disconnect()
          observer = undefined
          start()
        }, { rootMargin: '320px' })
        observer.observe(holder)
      }
    }
    return () => {
      disposed = true
      observer?.disconnect()
    }
  }, [url, wantsFullImage])

  const source = wantsFullImage ? url : (thumbnail ?? (failed ? url : undefined))
  return <span ref={holderRef} className={css.nodeImageHolder} data-node-image-state={source === undefined ? 'loading' : wantsFullImage ? 'full' : 'thumbnail'}>
    {source === undefined
      ? <span className={css.nodeImagePlaceholder} aria-hidden="true" />
      : <img
          src={source}
          alt={title}
          title={previewTitle}
          draggable={false}
          decoding="async"
          loading={wantsFullImage || failed ? 'lazy' : 'eager'}
          onDragStart={event => event.preventDefault()}
        />}
  </span>
}
