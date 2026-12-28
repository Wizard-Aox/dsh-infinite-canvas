/** Canvas-2D renderer shared by the live layer-workbench preview and PNG export. */
import { wrapPosterText as wrapWorkbenchText } from '../poster.ts'
import {
  isWorkbenchDocument, workbenchContentBounds, type WorkbenchDocument, type WorkbenchImageLayer,
  type WorkbenchTextLayer, type WorkbenchTextMeasure,
} from '../workbench.ts'
import type { CanvasAssetRef } from '../protocol.ts'

/** Guard against accidentally allocating a giant export bitmap when layers are
 *  far apart on the infinite workspace. */
const MAX_WORKBENCH_EXPORT_SIDE = 8192

/** A tiny dark alpha-silhouette cache used only while an image layer has outline aid on. */
const silhouettes = new WeakMap<HTMLImageElement, HTMLCanvasElement>()
/** Eight offsets emulate a 2px round dilation on the alpha silhouette. */
const OUTLINE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-2, -2], [-2, 0], [-2, 2], [0, -2], [0, 2], [2, -2], [2, 0], [2, 2],
]
const OUTLINE_COLOR = '#121218'
const OUTLINE_ALPHA = 0.84

export async function loadWorkbenchImage(asset: CanvasAssetRef): Promise<HTMLImageElement> {
  return await new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not load workbench image'))
    image.src = asset.url
  })
}

/** Build a solid dark silhouette from the image's original alpha channel. */
function silhouetteOf(image: HTMLImageElement): HTMLCanvasElement | null {
  const cached = silhouettes.get(image)
  if (cached !== undefined) return cached
  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  if (width <= 0 || height <= 0) return null
  const canvas = globalThis.document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (ctx === null) return null
  ctx.drawImage(image, 0, 0, width, height)
  // Keep the source alpha, replace every visible RGB sample with the halo ink.
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = OUTLINE_COLOR
  ctx.fillRect(0, 0, width, height)
  silhouettes.set(image, canvas)
  return canvas
}

function paintImageLayer(
  ctx: CanvasRenderingContext2D,
  layer: WorkbenchImageLayer,
  image: HTMLImageElement,
): void {
  const alpha = layer.opacity ?? 1
  if (alpha <= 0) return
  ctx.save()
  // Rotate around the layer's own centre; x/y remains the untransformed top-left.
  ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2)
  ctx.rotate((layer.rotation ?? 0) * Math.PI / 180)
  const left = -layer.width / 2
  const top = -layer.height / 2
  if (layer.outline === true) {
    const silhouette = silhouetteOf(image)
    if (silhouette !== null) {
      ctx.globalAlpha = alpha * OUTLINE_ALPHA
      for (const [dx, dy] of OUTLINE_OFFSETS) ctx.drawImage(silhouette, left + dx, top + dy, layer.width, layer.height)
    }
  }
  ctx.globalAlpha = alpha
  ctx.drawImage(image, left, top, layer.width, layer.height)
  ctx.restore()
}

function textFont(layer: WorkbenchTextLayer): string {
  return `${layer.bold ? 700 : 400} ${layer.fontSize}px ${layer.fontFamily}`
}

function paintTextLayer(ctx: CanvasRenderingContext2D, layer: WorkbenchTextLayer): void {
  const alpha = layer.opacity ?? 1
  if (alpha <= 0) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.font = textFont(layer)
  ctx.fillStyle = layer.color
  ctx.textBaseline = 'top'
  ctx.textAlign = layer.align
  const x = layer.x + (layer.align === 'center' ? layer.width / 2 : layer.align === 'right' ? layer.width : 0)
  wrapWorkbenchText(layer.text, Math.max(1, layer.width), text => ctx.measureText(text).width).forEach((line, index) => {
    ctx.fillText(line, x, layer.y + index * layer.fontSize * 1.25)
  })
  ctx.restore()
}

/**
 * Paint world-space content in its native coordinates. The caller supplies the
 * canvas transform (viewport pan/zoom or export translation), so the same
 * routine works for the infinite preview and bounding-box PNG output.
 */
function paintWorkbenchContent(
  ctx: CanvasRenderingContext2D,
  document: WorkbenchDocument,
  images: ReadonlyMap<string, HTMLImageElement>,
): void {
  if (document.background !== undefined) {
    const background = images.get(document.background.assetId)
    if (background === undefined) throw new Error('Workbench background is not loaded')
    ctx.drawImage(background, 0, 0, document.width, document.height)
  }
  for (const layer of document.layers) {
    if (layer.visible === false) continue
    const alpha = layer.opacity ?? 1
    if (alpha <= 0) continue
    if (layer.type === 'image') {
      const image = images.get(layer.asset.assetId)
      if (image === undefined) throw new Error('Workbench layer image is not loaded')
      paintImageLayer(ctx, layer, image)
      continue
    }
    paintTextLayer(ctx, layer)
  }
}

/** Real canvas text measurement for accurate wrapped-text export bounds. */
export function createWorkbenchTextMeasurer(): WorkbenchTextMeasure | undefined {
  if (typeof globalThis.document === 'undefined') return undefined
  const canvas = globalThis.document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (ctx === null) return undefined
  return (text, layer) => {
    ctx.font = textFont(layer)
    return ctx.measureText(text).width
  }
}

/**
 * Paint one workbench document inside its original base frame. Kept as the
 * finite-frame helper for callers that explicitly want the legacy rectangle;
 * the live preview uses paintWorkbenchViewport and export uses renderWorkbench.
 */
export function paintWorkbench(
  canvas: HTMLCanvasElement,
  document: WorkbenchDocument,
  images: ReadonlyMap<string, HTMLImageElement>,
): void {
  const ctx = canvas.getContext('2d')
  if (ctx === null) throw new Error('Canvas 2D is unavailable')
  if (canvas.width !== document.width) canvas.width = document.width
  if (canvas.height !== document.height) canvas.height = document.height
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  paintWorkbenchContent(ctx, document, images)
}

export interface WorkbenchViewportPaint {
  width: number
  height: number
  zoom: number
  panX: number
  panY: number
  pixelRatio?: number
}

/**
 * Paint the visible part of the infinite workspace directly into a
 * viewport-sized canvas. World → screen mapping matches the DOM layer handles:
 * screen = viewportCentre + pan + (world − documentCentre) × zoom.
 */
export function paintWorkbenchViewport(
  canvas: HTMLCanvasElement,
  document: WorkbenchDocument,
  images: ReadonlyMap<string, HTMLImageElement>,
  viewport: WorkbenchViewportPaint,
): void {
  const width = Math.max(1, viewport.width)
  const height = Math.max(1, viewport.height)
  const rawRatio = viewport.pixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio : 1)
  const ratio = Math.min(2, Math.max(1, Number.isFinite(rawRatio) ? rawRatio : 1))
  const backingWidth = Math.max(1, Math.round(width * ratio))
  const backingHeight = Math.max(1, Math.round(height * ratio))
  if (canvas.width !== backingWidth) canvas.width = backingWidth
  if (canvas.height !== backingHeight) canvas.height = backingHeight
  const ctx = canvas.getContext('2d')
  if (ctx === null) throw new Error('Canvas 2D is unavailable')
  // Use the exact backing/CSS ratio on each axis so fractional viewport sizes
  // line up with the DOM layer handles without a sub-pixel drift.
  ctx.setTransform(backingWidth / width, 0, 0, backingHeight / height, 0, 0)
  ctx.clearRect(0, 0, width, height)
  const zoom = Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1
  const panX = Number.isFinite(viewport.panX) ? viewport.panX : 0
  const panY = Number.isFinite(viewport.panY) ? viewport.panY : 0
  ctx.save()
  ctx.translate(
    width / 2 + panX - document.width / 2 * zoom,
    height / 2 + panY - document.height / 2 * zoom,
  )
  ctx.scale(zoom, zoom)
  paintWorkbenchContent(ctx, document, images)
  ctx.restore()
}

/**
 * Resolve every referenced asset and render the full visible composition as a
 * PNG-ready canvas. Its origin is the world-space union of the base frame and
 * all visible layers, so moving/resizing layers outside the old base frame no
 * longer clips them. Hidden layers and transparent margins stay outside output.
 */
export async function renderWorkbench(document: WorkbenchDocument): Promise<HTMLCanvasElement> {
  if (!isWorkbenchDocument(document)) throw new Error('Invalid workbench recipe')
  await globalThis.document.fonts?.ready
  const assets = [...(document.background === undefined ? [] : [document.background]), ...document.layers.flatMap(layer => layer.type === 'image' ? [layer.asset] : [])]
  const unique = [...new Map(assets.map(asset => [asset.assetId, asset])).values()]
  const images = new Map(await Promise.all(unique.map(async asset => [asset.assetId, await loadWorkbenchImage(asset)] as const)))
  const bounds = workbenchContentBounds(document, createWorkbenchTextMeasurer())
  const left = Math.floor(bounds.minX)
  const top = Math.floor(bounds.minY)
  const width = Math.max(1, Math.ceil(bounds.maxX) - left)
  const height = Math.max(1, Math.ceil(bounds.maxY) - top)
  if (width > MAX_WORKBENCH_EXPORT_SIDE || height > MAX_WORKBENCH_EXPORT_SIDE) {
    throw new Error(`合成区域过大（${width} × ${height}），最长边不能超过 ${MAX_WORKBENCH_EXPORT_SIDE} 像素；请收拢图层或隐藏远处图层。`)
  }
  const canvas = globalThis.document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (ctx === null) throw new Error('Canvas 2D is unavailable')
  ctx.clearRect(0, 0, width, height)
  ctx.save()
  ctx.translate(-left, -top)
  paintWorkbenchContent(ctx, document, images)
  ctx.restore()
  return canvas
}
