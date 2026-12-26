/**
 * Canvas node image renderer with bounded-memory thumbnails.
 *
 * A canvas can hold dozens of multi-megapixel images. Mounting every original
 * in the DOM makes entry and zoom changes slow, so nodes at normal zoom show a
 * lazily generated WebP thumbnail (max edge 512px, decoded/encoded with a small
 * concurrency limit and cached across canvas visits). Zooming far enough in —
 * or a thumbnail failure — falls back to the original asset for full detail.
 */
import { useEffect, useRef, useState } from 'react'
import css from './canvas-workspace.module.css'

const THUMBNAIL_MAX_EDGE = 512
const FULL_IMAGE_THRESHOLD_PX = 560
const THUMBNAIL_CACHE_LIMIT = 800
const MAX_CONCURRENT_DECODES = 2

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
    decodeQueue.push(() => {
      // The release path always runs through finally below.
      resolve()
    })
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

function createThumbnail(url: string): Promise<string | undefined> {
  return new Promise(resolve => {
    const image = new Image()
    image.decoding = 'async'
    image.onerror = () => resolve(undefined)
    image.onload = () => {
      try {
        const sourceWidth = image.naturalWidth || 1
        const sourceHeight = image.naturalHeight || 1
        if (Math.max(sourceWidth, sourceHeight) <= THUMBNAIL_MAX_EDGE) {
          // Already thumbnail-sized: displaying the original costs almost nothing.
          resolve(url)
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
          if (blob === null) {
            resolve(undefined)
            return
          }
          resolve(URL.createObjectURL(blob))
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
      const created = await createThumbnail(url)
      if (created !== undefined) rememberThumbnail(url, created)
      return created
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
