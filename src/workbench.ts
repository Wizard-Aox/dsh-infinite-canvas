/**
 * Versioned local "layer workbench" recipe.
 *
 * A workbench document is ordered, independently transformable layers over an
 * unbounded workspace (or just transparent space when no layers exist). The
 * legacy `background` field is still accepted for old saved recipes, then
 * promoted into the bottom image layer so every visible object is editable.
 * It is intentionally framework-free: the host uses the validator before
 * persisting a canvas, while the browser uses the same module for live editing
 * and export. Legacy poster recipes (version 1) are migrated on read and never
 * rewritten in place.
 */
import { isPosterDocument, isRecipeAssetRef, wrapPosterText, type PosterDocument } from './poster.ts'
import type { CanvasAssetRef, WorkbenchInstanceDocument, WorkbenchInstanceSummary } from './protocol.ts'

export const MAX_WORKBENCH_LAYERS = 40
export const MAX_WORKBENCH_SIDE = 4096
/** Size of a brand-new workbench when no picture was selected as its base. */
export const DEFAULT_WORKBENCH_WIDTH = 1024
export const DEFAULT_WORKBENCH_HEIGHT = 1024
/** Layers may legitimately exceed the canvas while being positioned, so their
 *  independent bound is wider than the output document bound. */
export const MAX_WORKBENCH_LAYER_SIDE = 65_535
export const MAX_WORKBENCH_COORD = 131_072

export interface WorkbenchTextLayer {
  id: string
  type: 'text'
  /** Optional user-visible name; omitted names are derived from the content. */
  name?: string
  opacity?: number
  visible?: boolean
  x: number
  y: number
  width: number
  text: string
  fontSize: number
  fontFamily: 'sans-serif' | 'serif' | 'monospace'
  color: string
  bold: boolean
  align: 'left' | 'center' | 'right'
}

export interface WorkbenchImageLayer {
  id: string
  type: 'image'
  /** Original filename or a custom label shown in the layer list. */
  name?: string
  /** 0..1; omitted means opaque. */
  opacity?: number
  /** Omitted means visible. Hidden layers stay in the recipe and export skips them. */
  visible?: boolean
  x: number
  y: number
  width: number
  height: number
  /** Degrees around the layer's own centre. */
  rotation?: number
  /** Dark halo derived from the layer alpha; useful for guides on light art. */
  outline?: boolean
  asset: CanvasAssetRef
}

export type WorkbenchLayer = WorkbenchTextLayer | WorkbenchImageLayer

export interface WorkbenchDocument {
  version: 2
  width: number
  height: number
  /**
   * Legacy version-2 fixed background image. New documents store the former
   * background as the bottom image layer instead; `promoteWorkbenchBackground`
   * upgrades old recipes without changing what they render.
   */
  background?: CanvasAssetRef
  layers: WorkbenchLayer[]
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const positive = (value: unknown): value is number => finite(value) && value > 0 && value <= MAX_WORKBENCH_LAYER_SIDE
const side = (value: unknown): value is number => finite(value) && value > 0 && value <= MAX_WORKBENCH_SIDE
const coord = (value: unknown): value is number => finite(value) && Math.abs(value) <= MAX_WORKBENCH_COORD
const opacity = (value: unknown): boolean => value === undefined || (finite(value) && value >= 0 && value <= 1)
const visible = (value: unknown): boolean => value === undefined || typeof value === 'boolean'
const rotation = (value: unknown): boolean => value === undefined || (finite(value) && Math.abs(value) <= 36_000)

/** Validate an already-saved version-2 recipe before it is trusted by host or UI. */
export function isWorkbenchDocument(value: unknown): value is WorkbenchDocument {
  if (value === null || typeof value !== 'object') return false
  const document = value as Partial<WorkbenchDocument>
  if (document.version !== 2 || !side(document.width) || !side(document.height)
    || !Number.isInteger(document.width) || !Number.isInteger(document.height)
    || (document.background !== undefined && !isRecipeAssetRef(document.background)) || !Array.isArray(document.layers)
    || document.layers.length > MAX_WORKBENCH_LAYERS) return false
  const ids = new Set<string>()
  return document.layers.every(layer => {
    if (layer === null || typeof layer !== 'object' || typeof layer.id !== 'string'
      || layer.id.length === 0 || layer.id.length > 100 || ids.has(layer.id)) return false
    ids.add(layer.id)
    const base = layer as Partial<WorkbenchLayer>
    if (base.name !== undefined && (typeof base.name !== 'string' || base.name.length > 200)) return false
    if (!opacity(base.opacity) || !visible(base.visible)
      || !coord(base.x) || !coord(base.y) || !positive(base.width)) return false
    if (base.type === 'image') {
      if (!positive(base.height) || !rotation(base.rotation)
        || (base.outline !== undefined && typeof base.outline !== 'boolean')
        || !isRecipeAssetRef(base.asset)) return false
      return true
    }
    if (base.type !== 'text' || typeof base.text !== 'string' || base.text.length > 4000
      || !finite(base.fontSize) || base.fontSize < 8 || base.fontSize > 512
      || !['sans-serif', 'serif', 'monospace'].includes(base.fontFamily ?? '')
      || !/^#[a-f0-9]{6}$/i.test(base.color ?? '') || typeof base.bold !== 'boolean'
      || !['left', 'center', 'right'].includes(base.align ?? '')) return false
    return true
  })
}

/** A new transparent workbench with no fixed base and no layers yet. */
export function createEmptyWorkbenchDocument(
  width: number = DEFAULT_WORKBENCH_WIDTH,
  height: number = DEFAULT_WORKBENCH_HEIGHT,
): WorkbenchDocument {
  return { version: 2, width, height, layers: [] }
}

/**
 * Upgrade the old poster recipe without changing what it renders: every old
 * layer is visible and opaque, and old images are unrotated without a halo.
 */
export function upgradePosterDocument(poster: PosterDocument): WorkbenchDocument {
  return {
    version: 2,
    width: poster.width,
    height: poster.height,
    background: poster.background,
    layers: poster.layers.map(layer => layer.type === 'image'
      ? { ...layer, opacity: 1, visible: true, rotation: 0, outline: false }
      : { ...layer, opacity: 1, visible: true }),
  }
}

/** Read either a new workbench recipe or a legacy poster recipe from metadata. */
export function workbenchRecipeFrom(metadata: { workbench?: unknown; poster?: unknown }): WorkbenchDocument | undefined {
  if (isWorkbenchDocument(metadata.workbench)) return metadata.workbench
  if (isPosterDocument(metadata.poster)) return upgradePosterDocument(metadata.poster)
  return undefined
}

/** Wrap user-entered degrees into the conventional half-open [-180, 180) range. */
export function normalizeRotation(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0
  let value = degrees % 360
  if (value >= 180) value -= 360
  if (value < -180) value += 360
  return Object.is(value, -0) ? 0 : value
}

/**
 * Insert an image at native pixel size, centred on the document. Native scale
 * is deliberate: guides such as a 768x1024 skeleton placed on a 1024x1024
 * canvas start at x=128, y=0 instead of being silently stretched or shrunk.
 */
export function createWorkbenchImageLayer(input: {
  id: string
  name?: string
  asset: CanvasAssetRef
  canvasWidth: number
  canvasHeight: number
}): WorkbenchImageLayer {
  const width = Math.max(1, Math.round(input.asset.width))
  const height = Math.max(1, Math.round(input.asset.height))
  return {
    id: input.id,
    type: 'image',
    ...(input.name === undefined || input.name.trim() === '' ? {} : { name: input.name.trim().slice(0, 200) }),
    opacity: 1,
    visible: true,
    x: Math.round((input.canvasWidth - width) / 2),
    y: Math.round((input.canvasHeight - height) / 2),
    width,
    height,
    rotation: 0,
    outline: false,
    asset: input.asset,
  }
}

/** A full-frame image layer used for promoted legacy backgrounds / base seeds. */
function framedImageLayer(asset: CanvasAssetRef, width: number, height: number, layerId: string): WorkbenchImageLayer {
  return {
    id: layerId,
    type: 'image',
    ...(asset.name === undefined || asset.name.trim() === '' ? {} : { name: asset.name.trim().slice(0, 200) }),
    opacity: 1,
    visible: true,
    x: 0,
    y: 0,
    width,
    height,
    rotation: 0,
    outline: false,
    asset,
  }
}

/**
 * Move a legacy fixed background into the bottom-most image layer so it gets
 * a layer label, selection box and the same transform controls as every other
 * picture. Geometry and stacking are preserved; the input is never mutated.
 */
export function promoteWorkbenchBackground(document: WorkbenchDocument): WorkbenchDocument {
  const background = document.background
  if (background === undefined) return document
  // A legacy document could hold a background plus the full 40-layer budget.
  // Keep that rare recipe intact rather than creating an invalid 41-layer doc.
  if (document.layers.length >= MAX_WORKBENCH_LAYERS) return document
  const used = new Set(document.layers.map(layer => layer.id))
  const stem = `base-${background.assetId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'image'}`
  let layerId = stem
  let suffix = 1
  while (used.has(layerId)) {
    suffix += 1
    layerId = `${stem}-${suffix}`
  }
  const { background: _background, ...rest } = document
  return {
    ...rest,
    layers: [framedImageLayer(background, document.width, document.height, layerId), ...document.layers],
  }
}

/** Create the default text layer while preserving the poster tool's metrics. */
export function createWorkbenchTextLayer(input: {
  id: string
  text: string
  canvasWidth: number
  canvasHeight: number
}): WorkbenchTextLayer {
  const fontSize = Math.min(512, Math.max(8, Math.round(input.canvasWidth * 0.055)))
  return {
    id: input.id,
    type: 'text',
    opacity: 1,
    visible: true,
    x: Math.round(input.canvasWidth * 0.08),
    y: Math.round(input.canvasHeight * 0.08),
    width: Math.max(1, Math.round(input.canvasWidth * 0.84)),
    text: input.text,
    fontSize,
    fontFamily: 'sans-serif',
    color: '#ffffff',
    bold: true,
    align: 'left',
  }
}

/**
 * Append existing library/canvas assets as native-size image layers. The
 * source images are only referenced by immutable asset id; selection order is
 * preserved and anything beyond the layer budget is ignored, never truncated
 * into an invalid saved recipe. Returns the original document when full.
 */
export function appendWorkbenchImageAssets(
  document: WorkbenchDocument,
  entries: ReadonlyArray<{ id: string; asset: CanvasAssetRef; name?: string }>,
): { document: WorkbenchDocument; addedIds: string[] } {
  const room = Math.max(0, MAX_WORKBENCH_LAYERS - document.layers.length)
  const accepted = entries.slice(0, room)
  if (accepted.length === 0) return { document, addedIds: [] }
  const added = accepted.map(entry => createWorkbenchImageLayer({
    id: entry.id,
    name: entry.name ?? entry.asset.name,
    asset: entry.asset,
    canvasWidth: document.width,
    canvasHeight: document.height,
  }))
  return {
    document: { ...document, layers: [...document.layers, ...added] },
    addedIds: added.map(layer => layer.id),
  }
}

/** Return a copy whose selected layer is moved to the top or bottom of the z-order. */
export function reorderWorkbenchLayer(document: WorkbenchDocument, layerId: string, direction: 'front' | 'back'): WorkbenchDocument {
  const index = document.layers.findIndex(layer => layer.id === layerId)
  if (index < 0) return document
  const layer = document.layers[index]!
  const rest = document.layers.filter(item => item.id !== layerId)
  return { ...document, layers: direction === 'front' ? [...rest, layer] : [layer, ...rest] }
}

/** Move one layer to just above (in front of) or below (behind) another layer. */
export function moveWorkbenchLayer(
  document: WorkbenchDocument,
  layerId: string,
  targetId: string,
  placement: 'above' | 'below',
): WorkbenchDocument {
  if (layerId === targetId) return document
  const moved = document.layers.find(layer => layer.id === layerId)
  if (moved === undefined || !document.layers.some(layer => layer.id === targetId)) return document
  const layers = document.layers.filter(layer => layer.id !== layerId)
  const targetIndex = layers.findIndex(layer => layer.id === targetId)
  // Array order is back → front, so "above" inserts immediately after target.
  layers.splice(targetIndex + (placement === 'above' ? 1 : 0), 0, moved)
  if (layers.every((layer, index) => layer.id === document.layers[index]?.id)) return document
  return { ...document, layers }
}

export interface WorkbenchBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export type WorkbenchTextMeasure = (text: string, layer: WorkbenchTextLayer) => number

/**
 * World-space bounds of the infinite workbench composition: the original base
 * frame (0,0 → width,height) union every visible layer. Hidden layers never
 * enlarge the PNG output. Text wrapping can use a real canvas measurer from the
 * renderer; the pure fallback is deliberately conservative for headless code.
 */
export function workbenchContentBounds(document: WorkbenchDocument, measureText?: WorkbenchTextMeasure): WorkbenchBounds {
  let minX = 0
  let minY = 0
  let maxX = document.width
  let maxY = document.height
  const include = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  const measureLine = measureText ?? ((text: string, layer: WorkbenchTextLayer): number => text.length * layer.fontSize * 0.85)
  for (const layer of document.layers) {
    if (layer.visible === false || (layer.opacity ?? 1) <= 0) continue
    if (layer.type === 'image') {
      const radians = (layer.rotation ?? 0) * Math.PI / 180
      const cos = Math.cos(radians)
      const sin = Math.sin(radians)
      const cx = layer.x + layer.width / 2
      const cy = layer.y + layer.height / 2
      const outline = layer.outline === true ? 2 : 0
      for (const [dx, dy] of [
        [-layer.width / 2, -layer.height / 2],
        [layer.width / 2, -layer.height / 2],
        [layer.width / 2, layer.height / 2],
        [-layer.width / 2, layer.height / 2],
      ] as const) {
        const x = cx + dx * cos - dy * sin
        const y = cy + dx * sin + dy * cos
        include(x - outline, y - outline)
        include(x + outline, y + outline)
      }
      continue
    }
    const lines = wrapPosterText(layer.text, Math.max(1, layer.width), text => measureLine(text, layer))
    const lineHeight = layer.fontSize * 1.25
    const height = Math.max(lineHeight, Math.max(1, lines.length) * lineHeight)
    include(layer.x, layer.y)
    include(layer.x + layer.width, layer.y + height)
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Build the initial workbench for one selected picture: it becomes an editable
 * bottom image layer and sets the document's base frame to its native aspect
 * ratio, shrinking only past the document-side bound.
 */
export function createWorkbenchDocumentForAsset(asset: CanvasAssetRef, layerId = 'base-image'): WorkbenchDocument {
  const scale = Math.min(1, MAX_WORKBENCH_SIDE / Math.max(asset.width, asset.height, 1))
  const width = Math.max(1, Math.round(asset.width * scale))
  const height = Math.max(1, Math.round(asset.height * scale))
  return { version: 2, width, height, layers: [framedImageLayer(asset, width, height, layerId)] }
}

/** Summary row for the workbench instance switcher (same shape as a canvas row). */
export function summarizeWorkbenchInstance(instance: WorkbenchInstanceDocument, favorite = false): WorkbenchInstanceSummary {
  return {
    id: instance.id,
    title: instance.title,
    revision: instance.revision,
    layerCount: instance.workbench.layers.length,
    createdAt: instance.createdAt,
    updatedAt: instance.updatedAt,
    ...favorite ? { favorite: true } : {},
  }
}

/**
 * Three-way merge for workbench autosave conflicts. Local edits win for any
 * element the local tab changed; server-only layers (for example an image
 * appended from the main canvas while this workbench was open) are preserved
 * after the local layer order. The same identity-based rule covers background
 * and document dimensions, so no side's independent work is dropped.
 */
export function mergeWorkbenchDocuments(base: WorkbenchDocument, local: WorkbenchDocument, server: WorkbenchDocument): WorkbenchDocument {
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)
  if (same(local, base)) return server
  if (same(server, base) || same(local, server)) return local

  const width = local.width !== base.width ? local.width : server.width
  const height = local.height !== base.height ? local.height : server.height
  const background = same(local.background, base.background) ? server.background : local.background
  const baseById = new Map(base.layers.map(layer => [layer.id, layer]))
  const serverById = new Map(server.layers.map(layer => [layer.id, layer]))
  const localIds = new Set(local.layers.map(layer => layer.id))
  const layers: WorkbenchLayer[] = []

  for (const layer of local.layers) {
    const baseLayer = baseById.get(layer.id)
    const serverLayer = serverById.get(layer.id)
    // Locally added layers always survive; edited layers take the local copy.
    if (baseLayer === undefined || !same(layer, baseLayer)) {
      layers.push(layer)
      continue
    }
    // Local layer unchanged: adopt the server's edit, or honor its deletion.
    if (serverLayer !== undefined) layers.push(serverLayer)
  }
  // Layers created only on the server (external append) keep their order after
  // the local list; pre-existing layers removed locally stay deleted.
  for (const layer of server.layers) {
    if (!localIds.has(layer.id) && !baseById.has(layer.id)) layers.push(layer)
  }
  return {
    version: 2,
    width,
    height,
    ...background === undefined ? {} : { background },
    layers,
  }
}
