/**
 * Local layer-workbench model tests: legacy poster migration, native-size
 * centred insertion, transform defaults, validation and host persistence.
 * No user canvas or real image asset is touched; the store test uses a temp root.
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CanvasStore } from '../src/canvas-store.ts'
import { isPosterDocument, type PosterDocument } from '../src/poster.ts'
import type { CanvasAssetRef, CanvasNode, WorkbenchInstanceDocument } from '../src/protocol.ts'
import {
  DEFAULT_WORKBENCH_HEIGHT, DEFAULT_WORKBENCH_WIDTH, MAX_WORKBENCH_LAYER_SIDE, MAX_WORKBENCH_LAYERS, appendWorkbenchImageAssets,
  createEmptyWorkbenchDocument, createWorkbenchDocumentForAsset, createWorkbenchImageLayer, createWorkbenchTextLayer,
  isWorkbenchDocument, mergeWorkbenchDocuments, moveWorkbenchLayer, normalizeRotation, reorderWorkbenchLayer,
  promoteWorkbenchBackground, summarizeWorkbenchInstance, upgradePosterDocument, workbenchContentBounds, workbenchRecipeFrom,
  type WorkbenchDocument,
} from '../src/workbench.ts'
import {
  DEFAULT_WORKBENCH_INSTANCE_TITLE, WorkbenchInstanceCapacityError, WorkbenchInstanceConflictError, WorkbenchInstanceStore,
} from '../src/workbench-instance-store.ts'
import {
  MAX_WORKBENCH_ZOOM, MIN_WORKBENCH_ZOOM, WORKBENCH_FIT_PADDING, clampWorkbenchView, fitWorkbenchContent,
  fitWorkbenchPreview, panWorkbenchView, zoomWorkbenchView,
} from '../src/workbench-view.ts'
import { LOCAL_IMAGE_MIME_TYPES, supportedLocalImageMime } from '../src/client/local-image-files.ts'

const ref = (tag: string, width: number, height: number): CanvasAssetRef => {
  const assetId = tag.repeat(64).slice(0, 64) + (width === height ? '.jpg' : '.png')
  return {
    assetId,
    url: `/api/dsh-imagegen/canvas/asset/${assetId}`,
    mime: width === height ? 'image/jpeg' : 'image/png',
    bytes: 123,
    width,
    height,
    origin: 'upload',
    kind: 'image',
    name: `${tag}.png`,
  }
}

const base = ref('a', 1024, 1024)
const guide = ref('b', 768, 1024)
const custom = ref('c', 320, 180)

// 1. Native-size insertion is centred, including the exact 768→1024 pose case.
const skeleton = createWorkbenchImageLayer({ id: 'guide', name: '  02_pose.png  ', asset: guide, canvasWidth: 1024, canvasHeight: 1024 })
assert.deepEqual(
  [skeleton.x, skeleton.y, skeleton.width, skeleton.height],
  [128, 0, 768, 1024],
  'transparent guide starts at its native size with no fitting/stretch',
)
assert.equal(skeleton.name, '02_pose.png')
assert.deepEqual([skeleton.opacity, skeleton.visible, skeleton.rotation, skeleton.outline], [1, true, 0, false])
const centeredOdd = createWorkbenchImageLayer({ id: 'custom', asset: custom, canvasWidth: 1024, canvasHeight: 1024 })
assert.deepEqual([centeredOdd.x, centeredOdd.y, centeredOdd.width, centeredOdd.height], [352, 422, 320, 180])

// 2. Text defaults retain the poster metrics and gain visibility/opacity defaults.
const text = createWorkbenchTextLayer({ id: 'title', text: '标题', canvasWidth: 1024, canvasHeight: 1024 })
assert.deepEqual([text.x, text.y, text.width, text.fontSize], [82, 82, 860, 56])
assert.deepEqual([text.opacity, text.visible], [1, true])

const document: WorkbenchDocument = {
  version: 2,
  width: 1024,
  height: 1024,
  background: base,
  layers: [text, skeleton, centeredOdd],
}
assert.equal(isWorkbenchDocument(document), true, 'complete workbench recipe validates')
const blank = createEmptyWorkbenchDocument()
assert.deepEqual(blank, { version: 2, width: DEFAULT_WORKBENCH_WIDTH, height: DEFAULT_WORKBENCH_HEIGHT, layers: [] })
assert.equal(isWorkbenchDocument(blank), true, 'transparent blank workbench without a base is valid')
assert.equal('background' in blank, false, 'blank workbench stores no placeholder asset')

// 3. Every optional transform is bounded and typed; invalid recipes never reach disk.
const mutate = (change: (value: any) => void): unknown => {
  const copy = JSON.parse(JSON.stringify(document)) as any
  change(copy)
  return copy
}
assert.equal(isWorkbenchDocument(mutate(value => { value.version = 1 })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.background = { ...base, url: 'https://example.test/x.png' } })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers.push({ ...centeredOdd, id: 'guide' }) })), false, 'duplicate layer ids rejected')
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].opacity = 1.01 })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].opacity = -0.01 })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].visible = 'yes' })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].outline = 'yes' })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].rotation = 36_001 })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].width = 0 })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].height = MAX_WORKBENCH_LAYER_SIDE + 1 })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[0].fontFamily = 'comic-sans' })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[0].color = 'red' })), false)
assert.equal(isWorkbenchDocument(mutate(value => { value.layers[1].x = -20; value.layers[1].rotation = -180; value.layers[1].opacity = 0.35; value.layers[1].outline = true })), true, 'overhang, rotation, partial opacity and halo are valid')

// 4. Old version-1 posters upgrade additively without changing geometry/order.
const legacy: PosterDocument = {
  version: 1,
  width: 1024,
  height: 1024,
  background: base,
  layers: [
    { id: 'old-logo', type: 'image', x: 100, y: 200, width: 320, height: 180, asset: custom },
    { id: 'old-text', type: 'text', x: 10, y: 20, width: 800, text: '旧海报', fontSize: 48, fontFamily: 'serif', color: '#ffffff', bold: true, align: 'center' },
  ],
}
assert.equal(isPosterDocument(legacy), true)
const upgraded = upgradePosterDocument(legacy)
assert.equal(isWorkbenchDocument(upgraded), true)
assert.deepEqual(upgraded.layers[0], { ...legacy.layers[0], opacity: 1, visible: true, rotation: 0, outline: false })
assert.deepEqual(upgraded.layers[1], { ...legacy.layers[1], opacity: 1, visible: true })
const upgradedAgain = upgradePosterDocument(legacy)
assert.notEqual(upgradedAgain, upgraded, 'legacy recipe is returned as a fresh object')
assert.deepEqual(legacy.layers[0], { id: 'old-logo', type: 'image', x: 100, y: 200, width: 320, height: 180, asset: custom }, 'legacy input not mutated')
assert.deepEqual(workbenchRecipeFrom({ poster: legacy }), upgraded)
assert.equal(workbenchRecipeFrom({ workbench: document, poster: legacy }), document, 'new recipe wins when both exist')
assert.equal(workbenchRecipeFrom({ workbench: { version: 99 } }), undefined)
assert.deepEqual(workbenchRecipeFrom({ workbench: { version: 99 }, poster: legacy }), upgraded, 'invalid new recipe falls back to readable legacy')

// 5. Rotation is canonicalised for numeric controls.
assert.equal(normalizeRotation(370), 10)
assert.equal(normalizeRotation(-190), 170)
assert.equal(normalizeRotation(180), -180)
assert.equal(normalizeRotation(540), -180)
assert.equal(Object.is(normalizeRotation(-0), 0), true)
assert.equal(normalizeRotation(Number.NaN), 0)

// 6. Z-order helpers are immutable and clamp to the two ends.
const front = reorderWorkbenchLayer(document, 'title', 'front')
assert.deepEqual(front.layers.map(layer => layer.id), ['guide', 'custom', 'title'])
assert.deepEqual(document.layers.map(layer => layer.id), ['title', 'guide', 'custom'])
const back = reorderWorkbenchLayer(front, 'title', 'back')
assert.deepEqual(back.layers.map(layer => layer.id), ['title', 'guide', 'custom'])
assert.equal(reorderWorkbenchLayer(document, 'missing', 'front'), document)

// 6b. Layer-list drag reorder places a layer directly above/below its drop target.
const draggedAbove = moveWorkbenchLayer(document, 'title', 'custom', 'above')
assert.deepEqual(draggedAbove.layers.map(layer => layer.id), ['guide', 'custom', 'title'], 'above puts the dragged layer in front of target')
const draggedBelow = moveWorkbenchLayer(document, 'title', 'custom', 'below')
assert.deepEqual(draggedBelow.layers.map(layer => layer.id), ['guide', 'title', 'custom'], 'below puts it just behind target')
assert.deepEqual(document.layers.map(layer => layer.id), ['title', 'guide', 'custom'], 'drag reorder is immutable')
assert.equal(moveWorkbenchLayer(document, 'missing', 'custom', 'above'), document)
assert.equal(moveWorkbenchLayer(document, 'title', 'missing', 'above'), document)
assert.equal(moveWorkbenchLayer(document, 'title', 'custom', 'above').layers.length, 3)
assert.equal(moveWorkbenchLayer(document, 'guide', 'title', 'above'), document, 'a no-op move keeps the original reference')

// 6c. Infinite-workspace content bounds grow with visible layers outside the base frame.
const outsideLayers: WorkbenchDocument = {
  ...document,
  layers: [
    { ...skeleton, id: 'outside-right', x: 1200, y: -100, width: 300, height: 200, visible: true },
    { ...skeleton, id: 'hidden-far', x: 5000, y: 5000, width: 300, height: 200, visible: false },
  ],
}
assert.deepEqual(workbenchContentBounds(outsideLayers), { minX: 0, minY: -100, maxX: 1500, maxY: 1024 }, 'visible layers expand bounds; hidden far layers do not')
const wrappedBounds: WorkbenchDocument = {
  version: 2,
  width: 100,
  height: 100,
  layers: [{ ...text, id: 'wrapped', x: -50, y: -30, width: 100, fontSize: 20, text: 'abcdefghijkl' }],
}
assert.deepEqual(
  workbenchContentBounds(wrappedBounds, line => line.length * 10),
  { minX: -50, minY: -30, maxX: 100, maxY: 100 },
  'negative positions and wrapped text lines extend the composition bounds',
)

// 6d. Legacy fixed backgrounds become bottom editable layers (labels + handles).
const promoted = promoteWorkbenchBackground(document)
assert.equal(promoted.background, undefined, 'promoted document no longer uses a fixed background')
assert.deepEqual(promoted.layers.map(layer => layer.id), [
  `base-${base.assetId.slice(0, 12)}`, 'title', 'guide', 'custom',
], 'background is prepended below every existing layer')
const promotedBase = promoted.layers[0]
assert.ok(promotedBase?.type === 'image')
assert.deepEqual(
  [promotedBase.x, promotedBase.y, promotedBase.width, promotedBase.height, promotedBase.name, promotedBase.asset.assetId],
  [0, 0, 1024, 1024, 'a.png', base.assetId],
  'promoted base keeps the full original frame and asset identity',
)
assert.equal(document.background, base, 'promotion never mutates the source document')
assert.equal(document.layers.length, 3)
assert.equal(promoteWorkbenchBackground(blank), blank, 'documents without a background are returned unchanged')
const idCollision = promoteWorkbenchBackground({
  ...document,
  layers: [{ ...centeredOdd, id: `base-${base.assetId.slice(0, 12)}` }, ...document.layers],
})
assert.equal(new Set(idCollision.layers.map(layer => layer.id)).size, idCollision.layers.length, 'promoted layer id never collides with existing ids')
const fullLegacy = {
  ...document,
  layers: Array.from({ length: MAX_WORKBENCH_LAYERS }, (_, index) => ({
    ...centeredOdd, id: `legacy-full-${index}`,
  })),
}
assert.equal(promoteWorkbenchBackground(fullLegacy), fullLegacy, 'a full legacy document is left valid instead of exceeding the layer budget')

// 7. Library/canvas selections append in order as native-size layers; no input mutation.
const empty: WorkbenchDocument = { version: 2, width: 1024, height: 1024, background: base, layers: [] }
const added = appendWorkbenchImageAssets(empty, [
  { id: 'from-gallery', asset: { ...guide, name: '透明骨架' } },
  { id: 'from-canvas', asset: custom, name: '画布图片' },
])
assert.deepEqual(added.addedIds, ['from-gallery', 'from-canvas'])
assert.deepEqual(added.document.layers.map(layer => layer.id), ['from-gallery', 'from-canvas'])
assert.deepEqual(added.document.layers.map(layer => layer.type === 'image' ? [layer.name, layer.x, layer.y, layer.width, layer.height, layer.outline] : []), [
  ['透明骨架', 128, 0, 768, 1024, false],
  ['画布图片', 352, 422, 320, 180, false],
])
assert.equal(empty.layers.length, 0, 'append function does not mutate its source')
assert.equal(added.document.background, base, 'first selected image stays as the caller-provided base')
const namedByAsset = appendWorkbenchImageAssets(empty, [{ id: 'asset-name', asset: { ...custom, name: '贴纸.png' } }])
assert.equal(namedByAsset.document.layers[0]?.type === 'image' ? namedByAsset.document.layers[0].name : '', '贴纸.png')
const fromBlank = appendWorkbenchImageAssets(blank, [{ id: 'first-on-blank', asset: guide }])
assert.equal(isWorkbenchDocument(fromBlank.document), true)
assert.deepEqual(fromBlank.document.layers.map(layer => layer.type === 'image' ? [layer.x, layer.y, layer.width, layer.height] : []), [[128, 0, 768, 1024]], 'first layer on a blank 1024 square keeps its native size')
assert.equal('background' in fromBlank.document, false, 'adding layers never invents a fixed background')
assert.equal(blank.layers.length, 0, 'blank source stays untouched')
const fullEntries = Array.from({ length: MAX_WORKBENCH_LAYERS }, (_, index) => ({ id: `layer-${index}`, asset: custom }))
const fullResult = appendWorkbenchImageAssets(empty, fullEntries)
assert.equal(fullResult.document.layers.length, MAX_WORKBENCH_LAYERS)
assert.equal(isWorkbenchDocument(fullResult.document), true)
const overflow = appendWorkbenchImageAssets(fullResult.document, [{ id: 'one-too-many', asset: custom }])
assert.equal(overflow.document, fullResult.document, 'full workbench returns the same document')
assert.deepEqual(overflow.addedIds, [])
const recipePlusSelection = appendWorkbenchImageAssets(upgraded, [{ id: 'new-gallery-layer', asset: custom }])
assert.deepEqual(recipePlusSelection.document.layers.map(layer => layer.id), ['old-logo', 'old-text', 'new-gallery-layer'], 'reopening a recipe keeps existing layer order and appends picked images')

// 8. Host persistence accepts the new metadata, still accepts legacy poster,
// and rejects malformed new recipes before writing them.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-layer-workbench-'))
try {
  const store = new CanvasStore(root)
  const created = await store.create('图层工作台测试')
  const result: CanvasNode = {
    id: 'workbench-result',
    type: 'image',
    title: '可编辑图层',
    x: 500,
    y: 100,
    width: 1024,
    height: 1024,
    metadata: { asset: base, status: 'success', sourceNodeId: 'source', workbench: document },
  }
  const legacyNode: CanvasNode = {
    id: 'legacy-poster',
    type: 'image',
    title: '旧可编辑海报',
    x: 0,
    y: 0,
    width: 1024,
    height: 1024,
    metadata: { asset: base, status: 'success', poster: legacy },
  }
  const blankNode: CanvasNode = {
    id: 'blank-workbench',
    type: 'image',
    title: '透明合成',
    x: 500,
    y: 300,
    width: 1024,
    height: 1024,
    metadata: { asset: base, status: 'success', workbench: fromBlank.document },
  }
  const saved = await store.update(created.id, current => ({ ...current, nodes: [...current.nodes, result, legacyNode, blankNode] }))
  const read = await store.read(saved.id)
  assert.deepEqual(read?.nodes.find(node => node.id === 'workbench-result')?.metadata?.workbench, document)
  assert.deepEqual(read?.nodes.find(node => node.id === 'legacy-poster')?.metadata?.poster, legacy)
  assert.deepEqual(read?.nodes.find(node => node.id === 'blank-workbench')?.metadata?.workbench, fromBlank.document, 'backgroundless recipe survives host persistence')
  const invalid = {
    ...saved,
    nodes: [{ ...result, metadata: { ...result.metadata, workbench: { ...document, layers: [{ ...skeleton, opacity: 2 }] } } }],
  }
  await assert.rejects(() => store.save(invalid), /malformed canvas document/, 'invalid workbench recipe is refused by the store')
  const afterRejected = await store.read(saved.id)
  assert.deepEqual(afterRejected?.nodes.find(node => node.id === 'workbench-result')?.metadata?.workbench, document, 'rejected save leaves stored canvas untouched')
} finally {
  await fs.rm(root, { recursive: true, force: true })
}

// 9. Preview fitting, cursor-anchored zoom and pan bounds stay independent of layer geometry.
const squareFit = fitWorkbenchPreview(1024, 1024, 900, 650)
assert.ok(Math.abs(squareFit.scale - (650 - WORKBENCH_FIT_PADDING * 2) / 1024) < 1e-9)
assert.ok(Math.abs(squareFit.width - (650 - WORKBENCH_FIT_PADDING * 2)) < 1e-9)
assert.ok(Math.abs(squareFit.height - squareFit.width) < 1e-9, 'square artwork fits by its height without distortion')
const landscapeFit = fitWorkbenchPreview(1264, 848, 900, 650)
assert.ok(Math.abs(landscapeFit.width - (900 - WORKBENCH_FIT_PADDING * 2)) < 1e-9)
assert.ok(Math.abs(landscapeFit.height - landscapeFit.width * 848 / 1264) < 1e-9, 'wide artwork fits by its width preserving aspect ratio')
assert.deepEqual(fitWorkbenchPreview(1024, 1024, 0, 0), { width: 0, height: 0, scale: 0 })
assert.deepEqual(fitWorkbenchPreview(1024, 1024, 30, 30), { width: 0, height: 0, scale: 0 })

const zoomedAtCursor = zoomWorkbenchView({ zoom: 0.5, panX: 0, panY: 0 }, 1, { x: 100, y: -40 }, 1024, 1024, 800, 700)
assert.deepEqual(zoomedAtCursor, { zoom: 1, panX: -100, panY: 40 }, 'zoom keeps the artwork point under the cursor fixed')
const artworkBefore = ((100 - 0) / 0.5)
const artworkAfter = ((100 - zoomedAtCursor.panX) / zoomedAtCursor.zoom)
assert.ok(Math.abs(artworkAfter - artworkBefore) < 1e-9)
assert.equal(clampWorkbenchView({ zoom: 99, panX: 0, panY: 0 }, 1024, 1024, 800, 700).zoom, MAX_WORKBENCH_ZOOM)
assert.equal(clampWorkbenchView({ zoom: 0.0001, panX: 0, panY: 0 }, 1024, 1024, 800, 700).zoom, MIN_WORKBENCH_ZOOM)

assert.deepEqual(clampWorkbenchView({ zoom: 0.5, panX: 999, panY: -999 }, 1024, 1024, 800, 700), { zoom: 0.5, panX: 0, panY: 0 }, 'artwork smaller than the viewport stays centred')
assert.deepEqual(panWorkbenchView({ zoom: 1, panX: 0, panY: 0 }, 5000, -5000, 1024, 1024, 800, 700), { zoom: 1, panX: 112, panY: -162 }, 'pan clamps each axis to the artwork edges')
assert.deepEqual(panWorkbenchView({ zoom: 1, panX: 112, panY: -162 }, -1000, 1000, 1024, 1024, 800, 700), { zoom: 1, panX: -112, panY: 162 }, 'pan reaches the opposite edge')
assert.deepEqual(panWorkbenchView({ zoom: 1, panX: 10, panY: 10 }, Number.NaN, Number.POSITIVE_INFINITY, 1024, 1024, 800, 700), { zoom: 1, panX: 10, panY: 10 }, 'non-finite pointer deltas do not corrupt the view')
const zoomedToEdge = zoomWorkbenchView({ zoom: 2, panX: 112, panY: 0 }, 4, { x: 300, y: 0 }, 1024, 1024, 800, 700)
assert.deepEqual(zoomedToEdge, { zoom: 4, panX: -76, panY: 0 }, 'zooming a panned view keeps the point under the cursor anchored')
const zoomAtEdge = zoomWorkbenchView({ zoom: 1, panX: 112, panY: 0 }, 2, { x: -600, y: 0 }, 1024, 1024, 800, 700)
assert.equal(zoomAtEdge.panX, 624, 'cursor-anchored pan is clamped to the enlarged artwork edge')
assert.deepEqual(
  panWorkbenchView({ zoom: 1, panX: 0, panY: 0 }, 5000, -5000, 1024, 1024, 800, 700, false),
  { zoom: 1, panX: 5000, panY: -5000 },
  'infinite mode allows panning far outside the original base frame',
)
assert.deepEqual(
  clampWorkbenchView({ zoom: 0.5, panX: 999, panY: -999 }, 1024, 1024, 800, 700, false),
  { zoom: 0.5, panX: 999, panY: -999 },
  'infinite mode keeps an explicit pan even when zoomed out',
)
assert.deepEqual(
  zoomWorkbenchView({ zoom: 1, panX: 0, panY: 0 }, 2, { x: -600, y: 0 }, 1024, 1024, 800, 700, false),
  { zoom: 2, panX: 600, panY: 0 },
  'cursor-anchored zoom in infinite mode is not clamped back to the base frame',
)
const fittedOutside = fitWorkbenchContent({ minX: 1200, minY: -100, maxX: 1500, maxY: 100 }, 1024, 1024, 800, 600)
assert.ok(Math.abs(fittedOutside.zoom - fitWorkbenchPreview(300, 200, 800, 600).scale) < 1e-9, 'fit uses content bounds size')
assert.ok(Math.abs((400 + fittedOutside.panX + (1350 - 512) * fittedOutside.zoom) - 400) < 1e-6)
assert.ok(Math.abs((300 + fittedOutside.panY + (0 - 512) * fittedOutside.zoom) - 300) < 1e-6, 'fit centres the content bounds in the viewport')

// 10. OS file-drop accepts only the four raster types the asset endpoint stores.
assert.deepEqual([...LOCAL_IMAGE_MIME_TYPES], ['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
for (const mime of LOCAL_IMAGE_MIME_TYPES) assert.equal(supportedLocalImageMime({ name: 'picture', type: mime }), mime)
assert.equal(supportedLocalImageMime({ name: '骨架透明.PNG', type: '' }), 'image/png', 'generic/empty OS MIME falls back to a supported extension')
assert.equal(supportedLocalImageMime({ name: 'pose.JPEG', type: 'application/octet-stream' }), 'image/jpeg')
assert.equal(supportedLocalImageMime({ name: 'sprite.webp', type: '' }), 'image/webp')
assert.equal(supportedLocalImageMime({ name: 'frame.gif', type: 'image/gif' }), 'image/gif')
assert.equal(supportedLocalImageMime({ name: 'legacy.jpg', type: 'image/jpg' }), 'image/jpeg')
assert.equal(supportedLocalImageMime({ name: 'notes.png', type: 'image/svg+xml' }), undefined, 'explicit unsupported MIME is never guessed from extension')
assert.equal(supportedLocalImageMime({ name: 'icon.svg', type: 'image/svg+xml' }), undefined)
assert.equal(supportedLocalImageMime({ name: 'source.psd', type: '' }), undefined)
assert.equal(supportedLocalImageMime({ name: 'archive.zip', type: 'application/zip' }), undefined)
assert.equal(supportedLocalImageMime({ name: 'folder', type: '' }), undefined)

// 11. Persistent instances behave like an independent canvas ecosystem.
const instanceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-workbench-instance-'))
try {
  const store = new WorkbenchInstanceStore(instanceRoot)
  const first = await store.create()
  assert.equal(first.title, DEFAULT_WORKBENCH_INSTANCE_TITLE)
  assert.equal(first.version, 1)
  assert.equal(first.revision, 1)
  assert.equal(isWorkbenchDocument(first.workbench), true)
  assert.deepEqual(await store.list(), [summarizeWorkbenchInstance(first)], 'a new instance appears in the separate workbench index')

  const second = await store.create('  配方 A  ', document)
  assert.equal(second.title, '配方 A', 'create trims a custom title')
  let instances = await store.list()
  assert.equal(instances[0]?.id, second.id, 'newest instance is written first')
  assert.equal(instances[0]?.layerCount, document.layers.length + 1, 'legacy background counts as an editable layer after creation')
  assert.equal(second.workbench.background, undefined)
  assert.equal(second.workbench.layers[0]?.type === 'image' ? second.workbench.layers[0].asset.assetId : '', base.assetId)
  assert.equal(instances.some(item => item.id === first.id), true)

  const saved = await store.save({ ...first, title: '  重命名  ', workbench: JSON.parse(JSON.stringify(document)) as WorkbenchDocument }, first.revision)
  assert.equal(saved.title, '重命名')
  assert.equal(saved.revision, 2)
  await assert.rejects(() => store.save({ ...saved, title: 'stale' }, first.revision), WorkbenchInstanceConflictError, 'stale revision is rejected')
  instances = await store.setFavorite(saved.id, true)
  assert.equal(instances.find(item => item.id === saved.id)?.favorite, true)
  const savedAgain = await store.save({ ...saved, title: '保留收藏' }, saved.revision)
  assert.equal(savedAgain.revision, 3)
  instances = await store.list()
  assert.equal(instances.find(item => item.id === saved.id)?.favorite, true, 'saving preserves the favorite pin')

  const beforeLayers = savedAgain.workbench.layers.length
  const appended = await store.appendAssets(savedAgain.id, [guide, custom])
  assert.equal(appended.addedLayerIds.length, 2)
  assert.equal(appended.instance.revision, 4)
  assert.equal(appended.instance.workbench.layers.length, beforeLayers + 2, 'external add appends layers in selection order')
  assert.deepEqual(
    appended.instance.workbench.layers.slice(-2).map(layer => layer.type === 'image' ? layer.name : undefined),
    ['b.png', 'c.png'],
  )
  assert.equal(appended.instance.workbench.background, undefined, 'external add never reintroduces a fixed background')
  assert.equal(appended.instance.workbench.layers[0]?.type === 'image' ? appended.instance.workbench.layers[0].asset.assetId : '', base.assetId, 'the promoted base stays the bottom layer')

  // Instances written by v0.4.0 may still contain the legacy background on disk.
  const legacyPath = path.join(instanceRoot, 'instances', 'legacy-file.json')
  await fs.mkdir(path.dirname(legacyPath), { recursive: true })
  await fs.writeFile(legacyPath, JSON.stringify({
    version: 1, id: 'legacy-file', title: '旧实例', revision: 1, createdAt: 1, updatedAt: 1, workbench: document,
  }), 'utf8')
  const readLegacy = await store.read('legacy-file')
  assert.equal(readLegacy?.workbench.background, undefined, 'old on-disk background is promoted on read')
  assert.equal(readLegacy?.workbench.layers.length, 4)
  await store.appendAssets('legacy-file', [guide])
  const rewrittenLegacy = JSON.parse(await fs.readFile(legacyPath, 'utf8')) as WorkbenchInstanceDocument
  assert.equal(rewrittenLegacy.workbench.background, undefined, 'the next save writes the editable-layer form')
  assert.equal(rewrittenLegacy.workbench.layers.length, 5)

  const fullWorkbench: WorkbenchDocument = {
    ...createEmptyWorkbenchDocument(),
    layers: Array.from({ length: MAX_WORKBENCH_LAYERS }, (_, index) => createWorkbenchImageLayer({
      id: `full-${index}`, asset: custom, canvasWidth: 1024, canvasHeight: 1024,
    })),
  }
  const full = await store.create('full', fullWorkbench)
  await assert.rejects(() => store.appendAssets(full.id, [guide]), WorkbenchInstanceCapacityError, 'external add refuses to exceed 40 layers')
  assert.equal((await store.read(full.id))?.workbench.layers.length, MAX_WORKBENCH_LAYERS, 'a rejected batch leaves the instance untouched')
  await assert.rejects(() => store.save({
    ...savedAgain,
    workbench: { ...document, layers: [{ ...skeleton, opacity: 2 }] },
  }), /malformed workbench instance/, 'malformed recipes never reach an instance page')

  const remaining = await store.remove(savedAgain.id)
  assert.equal(remaining.some(item => item.id === savedAgain.id), false)
  assert.equal(await store.read(savedAgain.id), undefined)
  await assert.rejects(() => store.save({ ...savedAgain, title: 'resurrect' }), /实例不存在/, 'save cannot resurrect a removed instance')
  assert.equal(remaining.some(item => item.id === full.id), true, 'deleting one instance never touches the others')
  assert.deepEqual(createWorkbenchDocumentForAsset(guide), {
    version: 2,
    width: 768,
    height: 1024,
    layers: [{
      id: 'base-image',
      type: 'image',
      name: 'b.png',
      opacity: 1,
      visible: true,
      x: 0,
      y: 0,
      width: 768,
      height: 1024,
      rotation: 0,
      outline: false,
      asset: guide,
    }],
  }, 'first-time import creates an editable native-size bottom layer, not a hidden background')
} finally {
  await fs.rm(instanceRoot, { recursive: true, force: true })
}

// 12. Three-way merge keeps local editing while preserving external appends.
const localLayer = createWorkbenchImageLayer({ id: 'local-layer', asset: custom, canvasWidth: 1024, canvasHeight: 1024 })
const serverLayer = createWorkbenchImageLayer({ id: 'server-layer', asset: guide, canvasWidth: 1024, canvasHeight: 1024 })
const localDocument: WorkbenchDocument = { ...document, layers: [...document.layers, localLayer] }
const serverDocument: WorkbenchDocument = { ...document, layers: [...document.layers, serverLayer] }
const mergedBoth = mergeWorkbenchDocuments(document, localDocument, serverDocument)
assert.deepEqual(
  mergedBoth.layers.map(layer => layer.id),
  [...document.layers.map(layer => layer.id), 'local-layer', 'server-layer'],
  'local order is kept and server-only appended layers follow',
)
const editedLocal: WorkbenchDocument = {
  ...localDocument,
  layers: localDocument.layers.map(layer => layer.id === 'title' ? { ...layer, text: '本地修改' } : layer),
}
const mergedEdited = mergeWorkbenchDocuments(document, editedLocal, serverDocument)
assert.equal((mergedEdited.layers.find(layer => layer.id === 'title') as { text?: string } | undefined)?.text, '本地修改')
assert.equal(mergedEdited.layers.some(layer => layer.id === 'server-layer'), true, 'external append survives a simultaneous local edit')
const deletedLocal: WorkbenchDocument = { ...document, layers: document.layers.filter(layer => layer.id !== 'custom') }
const mergedDeleted = mergeWorkbenchDocuments(document, deletedLocal, { ...document, width: 2048 })
assert.equal(mergedDeleted.layers.some(layer => layer.id === 'custom'), false, 'local deletion wins when the server did not touch that layer')
assert.equal(mergedDeleted.width, 2048, 'server-side document dimensions are adopted when local is unchanged')
assert.deepEqual(mergeWorkbenchDocuments(document, document, serverDocument), serverDocument, 'unchanged local returns the server document')
assert.deepEqual(mergeWorkbenchDocuments(document, localDocument, document), localDocument, 'unchanged server returns the local document')

console.log('workbench.test.ts: all layer-workbench model and persistence tests passed')
