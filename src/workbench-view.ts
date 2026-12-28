/**
 * Pure preview-viewport maths for the layer workbench. `zoom` is the actual
 * CSS-pixel size of one artwork pixel (so 1 = 100%); pan is the offset of the
 * artwork centre from the viewport centre. Keeping this independent of React
 * and the DOM makes wheel-to-pointer anchoring and pan bounds testable.
 */
import type { WorkbenchBounds } from './workbench.ts'

export const MIN_WORKBENCH_ZOOM = 0.01
export const MAX_WORKBENCH_ZOOM = 8
/** Breathing room around the fitted artwork inside the preview viewport. */
export const WORKBENCH_FIT_PADDING = 20
export const WORKBENCH_ZOOM_STEP = 1.25

export interface WorkbenchPoint {
  x: number
  y: number
}

export interface WorkbenchView {
  zoom: number
  /** CSS-pixel offset of the stage centre from the viewport centre. */
  panX: number
  panY: number
}

export interface FittedWorkbenchPreview {
  width: number
  height: number
  scale: number
}

const finite = (value: number): boolean => Number.isFinite(value)

export function clampWorkbenchZoom(zoom: number): number {
  if (!finite(zoom)) return 1
  return Math.min(MAX_WORKBENCH_ZOOM, Math.max(MIN_WORKBENCH_ZOOM, zoom))
}

/** Largest artwork rectangle that fits the viewport with a small margin. */
export function fitWorkbenchPreview(
  documentWidth: number,
  documentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  padding: number = WORKBENCH_FIT_PADDING,
): FittedWorkbenchPreview {
  if (![documentWidth, documentHeight, viewportWidth, viewportHeight, padding].every(finite)
    || documentWidth <= 0 || documentHeight <= 0) return { width: 0, height: 0, scale: 0 }
  const availableWidth = Math.max(0, viewportWidth - padding * 2)
  const availableHeight = Math.max(0, viewportHeight - padding * 2)
  const scale = Math.min(availableWidth / documentWidth, availableHeight / documentHeight)
  if (!finite(scale) || scale <= 0) return { width: 0, height: 0, scale: 0 }
  return { width: documentWidth * scale, height: documentHeight * scale, scale }
}

/**
 * Keep the artwork from being thrown off screen. When it is smaller than the
 * viewport on an axis it stays centred on that axis; once it overflows, either
 * edge can be reached but never pulled past the viewport centre.
 */
export function clampWorkbenchView(
  view: WorkbenchView,
  documentWidth: number,
  documentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  bounded = true,
): WorkbenchView {
  const zoom = clampWorkbenchZoom(view.zoom)
  if (!bounded) {
    return {
      zoom,
      panX: finite(view.panX) ? view.panX : 0,
      panY: finite(view.panY) ? view.panY : 0,
    }
  }
  const maxPanX = Math.max(0, (documentWidth * zoom - Math.max(0, viewportWidth)) / 2)
  const maxPanY = Math.max(0, (documentHeight * zoom - Math.max(0, viewportHeight)) / 2)
  const clampedX = finite(view.panX) ? Math.min(maxPanX, Math.max(-maxPanX, view.panX)) : 0
  const clampedY = finite(view.panY) ? Math.min(maxPanY, Math.max(-maxPanY, view.panY)) : 0
  const panX = clampedX === 0 ? 0 : clampedX
  const panY = clampedY === 0 ? 0 : clampedY
  return { zoom, panX, panY }
}

/** Pan by a pointer delta in CSS pixels, clamped to the available artwork. */
export function panWorkbenchView(
  view: WorkbenchView,
  deltaX: number,
  deltaY: number,
  documentWidth: number,
  documentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  bounded = true,
): WorkbenchView {
  return clampWorkbenchView({
    zoom: view.zoom,
    panX: view.panX + (finite(deltaX) ? deltaX : 0),
    panY: view.panY + (finite(deltaY) ? deltaY : 0),
  }, documentWidth, documentHeight, viewportWidth, viewportHeight, bounded)
}

/**
 * Zoom while keeping the artwork point under `pointer` (relative to the
 * viewport centre) stationary. Omitting the pointer zooms around the centre.
 */
export function zoomWorkbenchView(
  view: WorkbenchView,
  nextZoom: number,
  pointer: WorkbenchPoint | null,
  documentWidth: number,
  documentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  bounded = true,
): WorkbenchView {
  const previousZoom = clampWorkbenchZoom(view.zoom)
  const zoom = clampWorkbenchZoom(nextZoom)
  const ratio = zoom / previousZoom
  const pointerX = pointer !== null && finite(pointer.x) ? pointer.x : 0
  const pointerY = pointer !== null && finite(pointer.y) ? pointer.y : 0
  return clampWorkbenchView({
    zoom,
    panX: pointerX - (pointerX - view.panX) * ratio,
    panY: pointerY - (pointerY - view.panY) * ratio,
  }, documentWidth, documentHeight, viewportWidth, viewportHeight, bounded)
}

/**
 * Fit an arbitrary world-space rectangle (for example the union of the base
 * frame and every visible layer) into the preview. The returned pan is still
 * expressed relative to the original document centre, matching the rest of
 * this module and the infinite workspace renderer.
 */
export function fitWorkbenchContent(
  bounds: WorkbenchBounds,
  documentWidth: number,
  documentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  padding: number = WORKBENCH_FIT_PADDING,
): WorkbenchView {
  const width = Math.max(1, bounds.maxX - bounds.minX)
  const height = Math.max(1, bounds.maxY - bounds.minY)
  const fitted = fitWorkbenchPreview(width, height, viewportWidth, viewportHeight, padding)
  const zoom = clampWorkbenchZoom(fitted.scale > 0 ? fitted.scale : 1)
  const centerX = (bounds.minX + bounds.maxX) / 2
  const centerY = (bounds.minY + bounds.maxY) / 2
  return {
    zoom,
    panX: (documentWidth / 2 - centerX) * zoom,
    panY: (documentHeight / 2 - centerY) * zoom,
  }
}
