/**
 * Pure canvas-document helpers shared by the host-side Agent tools and the
 * browser workspace. Nothing here touches the network, filesystem or React:
 * every function takes a document and returns a new document.
 */
import type {
  CanvasAssetRef,
  CanvasConnection,
  CanvasDocument,
  CanvasNode,
  CanvasNodeMetadata,
} from './protocol.ts'

export const IMAGE_NODE_SIZE = { width: 240, height: 240 } as const
export const TEXT_NODE_SIZE = { width: 280, height: 150 } as const
export const CONFIG_NODE_SIZE = { width: 320, height: 190 } as const
export const SKETCH_NODE_SIZE = { width: 300, height: 396 } as const
export const NODE_GAP = 90
/** Horizontal gap used by the canvas composer for generated image columns. */
export const CONFIG_RESULT_GAP_X = 80
export const CONFIG_RESULT_GAP_Y = 48

export function newCanvasId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.()
  return `${prefix}-${random ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
}

export function nodeMetadataOf(node: CanvasNode): NonNullable<CanvasNode['metadata']> {
  return node.metadata ?? {}
}

/** The raster asset carried by an image node (file/sketch placeholders return undefined). */
export function usableImageAsset(node: CanvasNode): CanvasAssetRef | undefined {
  if (node.type !== 'image') return undefined
  const asset = nodeMetadataOf(node).asset
  return asset !== undefined && asset.kind !== 'file' && asset.mime.startsWith('image/') ? asset : undefined
}

/** Direct incoming nodes of one node, in connection order (same order as the UI). */
export function upstreamCanvasNodes(document: CanvasDocument, nodeId: string): CanvasNode[] {
  const byId = new Map(document.nodes.map(node => [node.id, node]))
  return document.connections
    .filter(connection => connection.toNodeId === nodeId)
    .map(connection => byId.get(connection.fromNodeId))
    .filter((node): node is CanvasNode => node !== undefined)
}

export function sizeForCanvasAsset(asset: CanvasAssetRef): { width: number; height: number } {
  const ratio = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 1
  if (ratio >= 1) return { width: IMAGE_NODE_SIZE.width, height: Math.max(160, Math.round(IMAGE_NODE_SIZE.width / ratio)) }
  return { width: Math.max(200, Math.round(IMAGE_NODE_SIZE.height * ratio)), height: IMAGE_NODE_SIZE.height }
}

/**
 * Return only the canvas nodes that intersect the visible viewport, expanded
 * by `marginPx` screen pixels so partly visible / about-to-enter nodes are
 * already mounted. Pure DOM-free helper used by CanvasWorkspace virtualization.
 * Kept ids (selection, active drag/connect/annotation targets, menus) are always
 * returned even when they leave the viewport.
 */
export function visibleCanvasNodes(
  nodes: readonly CanvasNode[],
  viewport: { x: number; y: number; k: number },
  viewportSize: { width: number; height: number },
  options: { marginPx?: number; keepIds?: ReadonlySet<string> } = {},
): CanvasNode[] {
  if (viewportSize.width <= 0 || viewportSize.height <= 0) return [...nodes]
  const k = Number.isFinite(viewport.k) && viewport.k > 0 ? viewport.k : 1
  const margin = options.marginPx ?? 200
  const minX = (-viewport.x - margin) / k
  const maxX = (viewportSize.width - viewport.x + margin) / k
  const minY = (-viewport.y - margin) / k
  const maxY = (viewportSize.height - viewport.y + margin) / k
  const keep = options.keepIds
  return nodes.filter(node =>
    keep?.has(node.id) === true
    || (node.x + node.width >= minX && node.x <= maxX && node.y + node.height >= minY && node.y <= maxY))
}

/** Node footprint for a generation size ratio such as '1:1' or '16:9'. */
export function sizeFromRatio(size: string | undefined, spec: { width: number; height: number }): { width: number; height: number } {
  const match = /^(\d+):(\d+)$/.exec((size ?? '').trim())
  if (match === null) return { ...spec }
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return { ...spec }
  const ratio = width / height
  return ratio >= 1
    ? { width: spec.width, height: Math.max(160, Math.round(spec.width / ratio)) }
    : { width: Math.max(200, Math.round(spec.height * ratio)), height: spec.height }
}

export type CanvasHostCommandAction = 'add_node' | 'update_node' | 'connect'

export interface CanvasHostCommandResult {
  result: Record<string, unknown>
}

/** Add one node using the same field semantics as the browser canvas tool bridge. */
export function addNodeToDocument(
  document: CanvasDocument,
  payload: Record<string, unknown>,
  createId: () => string = () => newCanvasId('node-agent'),
): { document: CanvasDocument; node: CanvasNode; message: string } {
  const requestedType = String(payload.type ?? '')
  const id = typeof payload.id === 'string' && payload.id !== '' ? payload.id : createId()
  if (document.nodes.some(node => node.id === id)) throw new Error(`Canvas node "${id}" already exists.`)
  let node: CanvasNode
  if (requestedType === 'text') {
    const metadata: CanvasNodeMetadata = { text: '', fontSize: 14 }
    if (typeof payload.text === 'string') metadata.text = payload.text
    if (typeof payload.font_size === 'number' && Number.isFinite(payload.font_size)) metadata.fontSize = Math.max(8, Math.min(96, Math.round(payload.font_size)))
    if (typeof payload.bold === 'boolean') metadata.bold = payload.bold
    node = { id, type: 'text', title: '文本节点', x: 0, y: 0, width: TEXT_NODE_SIZE.width, height: TEXT_NODE_SIZE.height, metadata }
  } else if (requestedType === 'config') {
    const metadata: CanvasNodeMetadata = { status: 'idle' }
    if (typeof payload.prompt === 'string') metadata.prompt = payload.prompt
    if (typeof payload.model === 'string' && payload.model.trim() !== '') metadata.model = payload.model.trim()
    if (typeof payload.channel_id === 'string' && payload.channel_id !== '') metadata.channelId = payload.channel_id
    if (typeof payload.size === 'string' && payload.size !== '') metadata.size = payload.size
    if (typeof payload.quality === 'string' && payload.quality !== '') metadata.quality = payload.quality
    if (typeof payload.count === 'number' && Number.isFinite(payload.count)) metadata.count = Math.max(1, Math.min(4, Math.round(payload.count)))
    if (payload.mode === 'image' || payload.mode === 'text') metadata.mode = payload.mode
    node = { id, type: 'config', title: '生成配置', x: 0, y: 0, width: CONFIG_NODE_SIZE.width, height: CONFIG_NODE_SIZE.height, metadata }
  } else if (requestedType === 'sketch') {
    node = {
      id, type: 'image', title: '画板节点', x: 0, y: 0, width: SKETCH_NODE_SIZE.width, height: SKETCH_NODE_SIZE.height,
      metadata: { sketch: { strokes: [] }, status: 'idle' },
    }
  } else if (requestedType === 'image') {
    const asset = payload.asset
    if (typeof asset !== 'object' || asset === null || Array.isArray(asset)) {
      throw new Error('An image node needs a generated task image, local image or existing image source node.')
    }
    const imageAsset = asset as CanvasAssetRef
    if (imageAsset.kind === 'file' || !imageAsset.mime.startsWith('image/')) throw new Error('An image node needs an image asset.')
    const size = sizeForCanvasAsset(imageAsset)
    node = {
      id, type: 'image', title: '图片节点', x: 0, y: 0, width: size.width, height: size.height,
      metadata: { asset: imageAsset, status: 'success' },
    }
  } else {
    throw new Error(`Unsupported node type "${requestedType}". Use text, config, image, or sketch.`)
  }
  if (typeof payload.title === 'string' && payload.title.trim() !== '') node.title = payload.title.trim()
  const targetX = typeof payload.x === 'number' && Number.isFinite(payload.x) ? Math.round(payload.x) : undefined
  const targetY = typeof payload.y === 'number' && Number.isFinite(payload.y) ? Math.round(payload.y) : undefined
  if (targetX !== undefined || targetY !== undefined) {
    node.x = targetX ?? node.x
    node.y = targetY ?? node.y
  } else if (document.nodes.length > 0) {
    let right = -Infinity
    let top = Infinity
    for (const existing of document.nodes) {
      right = Math.max(right, existing.x + existing.width)
      top = Math.min(top, existing.y)
    }
    node.x = Math.round(right + NODE_GAP)
    node.y = Math.round(top)
  }
  return {
    document: { ...document, nodes: [...document.nodes, node] },
    node,
    message: `Added ${node.type} node "${node.title}".`,
  }
}

/** Update geometry/title/text/config fields of one node. */
export function updateNodeInDocument(
  document: CanvasDocument,
  payload: Record<string, unknown>,
): { document: CanvasDocument; node: CanvasNode; message: string } {
  const nodeId = typeof payload.node_id === 'string' ? payload.node_id : ''
  const existing = document.nodes.find(node => node.id === nodeId)
  if (existing === undefined) throw new Error(`Canvas node "${nodeId}" was not found.`)
  const hasTextFields = payload.text !== undefined || payload.font_size !== undefined || payload.bold !== undefined
  if (hasTextFields && existing.type !== 'text') throw new Error('text, font_size and bold can only update a text node.')
  const hasConfigFields = payload.prompt !== undefined || payload.model !== undefined || payload.channel_id !== undefined
    || payload.size !== undefined || payload.quality !== undefined || payload.count !== undefined || payload.mode !== undefined
  if (hasConfigFields && existing.type !== 'config') throw new Error('prompt, model, channel_id, size, quality, count and mode can only update a config node.')
  const metadata: CanvasNodeMetadata = { ...nodeMetadataOf(existing) }
  const next: CanvasNode = { ...existing, metadata }
  if (typeof payload.title === 'string' && payload.title.trim() !== '') next.title = payload.title.trim()
  if (typeof payload.x === 'number' && Number.isFinite(payload.x)) next.x = Math.round(payload.x)
  if (typeof payload.y === 'number' && Number.isFinite(payload.y)) next.y = Math.round(payload.y)
  if (typeof payload.width === 'number' && Number.isFinite(payload.width)) next.width = Math.max(80, Math.round(payload.width))
  if (typeof payload.height === 'number' && Number.isFinite(payload.height)) next.height = Math.max(60, Math.round(payload.height))
  if (existing.type === 'text') {
    if (typeof payload.text === 'string') metadata.text = payload.text
    if (typeof payload.font_size === 'number' && Number.isFinite(payload.font_size)) metadata.fontSize = Math.max(8, Math.min(96, Math.round(payload.font_size)))
    if (typeof payload.bold === 'boolean') metadata.bold = payload.bold
  } else if (existing.type === 'config') {
    if (typeof payload.prompt === 'string') metadata.prompt = payload.prompt
    if (typeof payload.model === 'string') metadata.model = payload.model.trim()
    if (typeof payload.channel_id === 'string') metadata.channelId = payload.channel_id
    if (typeof payload.size === 'string' && payload.size !== '') metadata.size = payload.size
    if (typeof payload.quality === 'string' && payload.quality !== '') metadata.quality = payload.quality
    if (typeof payload.count === 'number' && Number.isFinite(payload.count)) metadata.count = Math.max(1, Math.min(4, Math.round(payload.count)))
    if (payload.mode === 'image' || payload.mode === 'text') metadata.mode = payload.mode
  }
  return {
    document: { ...document, nodes: document.nodes.map(node => node.id === nodeId ? next : node) },
    node: next,
    message: `Updated canvas node "${next.title}".`,
  }
}

/** Add one directed edge; rejects self-connections and duplicate edges. */
export function connectNodesInDocument(
  document: CanvasDocument,
  payload: Record<string, unknown>,
  createId: () => string = () => newCanvasId('edge-agent'),
): { document: CanvasDocument; connection: CanvasConnection; message: string } {
  const fromId = typeof payload.from_node_id === 'string' ? payload.from_node_id : ''
  const toId = typeof payload.to_node_id === 'string' ? payload.to_node_id : ''
  if (fromId === toId) throw new Error('Cannot connect a node to itself.')
  if (!document.nodes.some(node => node.id === fromId)) throw new Error(`Source node "${fromId}" was not found.`)
  if (!document.nodes.some(node => node.id === toId)) throw new Error(`Target node "${toId}" was not found.`)
  if (document.connections.some(edge => edge.fromNodeId === fromId && edge.toNodeId === toId)) throw new Error('These nodes are already connected.')
  const connection: CanvasConnection = {
    id: typeof payload.connection_id === 'string' && payload.connection_id !== '' ? payload.connection_id : createId(),
    fromNodeId: fromId,
    toNodeId: toId,
  }
  return {
    document: { ...document, connections: [...document.connections, connection] },
    connection,
    message: 'Connected canvas nodes.',
  }
}

/** Apply a host-side canvas command to a document, returning the new document. */
export function applyCanvasDocumentCommand(
  document: CanvasDocument,
  action: CanvasHostCommandAction,
  payload: Record<string, unknown>,
): { document: CanvasDocument; result: Record<string, unknown>; node?: CanvasNode; connection?: CanvasConnection } {
  if (action === 'add_node') {
    const applied = addNodeToDocument(document, payload)
    const { node } = applied
    return {
      document: applied.document, node,
      result: { node_id: node.id, type: node.type, title: node.title, x: node.x, y: node.y, width: node.width, height: node.height, message: applied.message },
    }
  }
  if (action === 'update_node') {
    const applied = updateNodeInDocument(document, payload)
    const { node } = applied
    return {
      document: applied.document, node,
      result: { node_id: node.id, type: node.type, title: node.title, x: node.x, y: node.y, width: node.width, height: node.height, message: applied.message },
    }
  }
  if (action === 'connect') {
    const applied = connectNodesInDocument(document, payload)
    return {
      document: applied.document, connection: applied.connection,
      result: { connection_id: applied.connection.id, from_node_id: applied.connection.fromNodeId, to_node_id: applied.connection.toNodeId, message: applied.message },
    }
  }
  throw new Error(`Unsupported canvas Agent action "${String(action)}".`)
}

export interface ConfigNodeRunInputs {
  configNode: CanvasNode
  inputs: CanvasNode[]
  prompt: string
  referenceNodes: CanvasNode[]
  model?: string
  channelId?: string
  size: string
  quality: string
  count: number
}

/**
 * Resolve a config node into generation inputs exactly like the UI composer:
 * config.metadata.prompt wins; otherwise connected non-annotation text nodes are
 * joined with newlines. Direct incoming image nodes become references in
 * connection order; the first usable image is the edit base.
 */
export function resolveConfigNodeInputs(document: CanvasDocument, configNodeId: string): ConfigNodeRunInputs {
  const configNode = document.nodes.find(node => node.id === configNodeId)
  if (configNode === undefined) throw new Error(`Canvas config node "${configNodeId}" was not found.`)
  if (configNode.type !== 'config') throw new Error(`Canvas node "${configNodeId}" is not a config node (it is ${configNode.type}).`)
  const metadata = nodeMetadataOf(configNode)
  const inputs = upstreamCanvasNodes(document, configNode.id)
  const upstreamText = inputs
    .filter(node => node.type === 'text' && nodeMetadataOf(node).annotation === undefined && (nodeMetadataOf(node).text ?? '').trim() !== '')
    .map(node => nodeMetadataOf(node).text!.trim())
  const prompt = (metadata.prompt ?? '').trim() !== ''
    ? (metadata.prompt ?? '').trim()
    : upstreamText.join('\n')
  if (prompt === '') throw new Error(`Canvas config node "${configNodeId}" has no prompt. Set its prompt or connect a text node.`)
  const referenceNodes = inputs.filter(node => usableImageAsset(node) !== undefined)
  const rawCount = typeof metadata.count === 'number' && Number.isFinite(metadata.count) ? Math.round(metadata.count) : 1
  return {
    configNode,
    inputs,
    prompt,
    referenceNodes,
    ...(typeof metadata.model === 'string' && metadata.model.trim() !== '' ? { model: metadata.model.trim() } : {}),
    ...(typeof metadata.channelId === 'string' && metadata.channelId !== '' ? { channelId: metadata.channelId } : {}),
    size: typeof metadata.size === 'string' && metadata.size.trim() !== '' ? metadata.size.trim() : 'auto',
    quality: typeof metadata.quality === 'string' && metadata.quality.trim() !== '' ? metadata.quality.trim() : 'auto',
    count: Math.min(4, Math.max(1, rawCount)),
  }
}

export interface ConfigRunPlacementInput {
  taskId: string
  prompt: string
  model: string
  channelId: string
  size: string
  quality: string
  count: number
}

/**
 * Mirror CanvasWorkspace.submitComposer at submit time: remember the last-used
 * config values on the config node, then append `count` generating image nodes
 * to its right (CONFIG_RESULT_GAP_X apart) and connect config → each image node.
 */
export function placeConfigRun(
  document: CanvasDocument,
  configNodeId: string,
  run: ConfigRunPlacementInput,
  createNodeId: () => string = () => newCanvasId('node-agent'),
  createEdgeId: () => string = () => newCanvasId('edge-agent'),
): { document: CanvasDocument; nodes: CanvasNode[]; connections: CanvasConnection[] } {
  const configIndex = document.nodes.findIndex(node => node.id === configNodeId)
  if (configIndex < 0) throw new Error(`Canvas config node "${configNodeId}" was not found.`)
  const config = document.nodes[configIndex]!
  if (config.type !== 'config') throw new Error(`Canvas node "${configNodeId}" is not a config node.`)
  const updatedConfig: CanvasNode = {
    ...config,
    metadata: {
      ...nodeMetadataOf(config),
      prompt: run.prompt,
      model: run.model,
      channelId: run.channelId,
      size: run.size,
      quality: run.quality,
      count: run.count,
    },
  }
  const footprint = sizeFromRatio(run.size, IMAGE_NODE_SIZE)
  const originX = updatedConfig.x + updatedConfig.width + CONFIG_RESULT_GAP_X
  const originY = updatedConfig.y
  const nodes: CanvasNode[] = []
  const connections: CanvasConnection[] = []
  for (let index = 0; index < Math.max(1, Math.min(4, Math.round(run.count))); index += 1) {
    const id = createNodeId()
    nodes.push({
      id, type: 'image', title: '图片节点',
      x: Math.round(originX), y: Math.round(originY + index * (footprint.height + CONFIG_RESULT_GAP_Y)),
      width: footprint.width, height: footprint.height,
      metadata: {
        status: 'generating', taskId: run.taskId, sourceNodeId: configNodeId,
        prompt: run.prompt, model: run.model, size: run.size,
        quality: run.quality, channelId: run.channelId,
      },
    })
    connections.push({ id: createEdgeId(), fromNodeId: configNodeId, toNodeId: id })
  }
  return {
    document: {
      ...document,
      nodes: [...document.nodes.map((node, index) => index === configIndex ? updatedConfig : node), ...nodes],
      connections: [...document.connections, ...connections],
    },
    nodes,
    connections,
  }
}

export interface ConfigTaskOutcome {
  taskId: string
  status: 'completed' | 'failed' | 'cancelled'
  error?: string
  assets: ReadonlyArray<CanvasAssetRef | undefined>
}

/**
 * Mirror CanvasWorkspace task intake for background config-node runs: fill the
 * generating placeholder nodes for `taskId` with generated assets, mark failures
 * with an error, and append extra results as sibling image nodes below the last
 * placeholder while keeping them connected to the config node.
 */
export function applyConfigTaskOutcome(
  document: CanvasDocument,
  outcome: ConfigTaskOutcome,
  createNodeId: () => string = () => newCanvasId('node-agent'),
  createEdgeId: () => string = () => newCanvasId('edge-agent'),
): CanvasDocument {
  const targets = document.nodes.filter(node => node.type === 'image' && nodeMetadataOf(node).taskId === outcome.taskId && nodeMetadataOf(node).status === 'generating')
  if (targets.length === 0) return document
  const targetIds = new Set(targets.map(node => node.id))
  if (outcome.status !== 'completed' || outcome.assets.length === 0) {
    const message = outcome.error ?? (outcome.status === 'cancelled' ? '生成已取消' : '生成失败')
    return {
      ...document,
      nodes: document.nodes.map(node => targetIds.has(node.id)
        ? { ...node, metadata: { ...nodeMetadataOf(node), status: 'error' as const, error: message } }
        : node),
    }
  }
  const assetByNode = new Map<string, CanvasAssetRef>()
  targets.forEach((node, index) => {
    const asset = outcome.assets[index]
    if (asset !== undefined) assetByNode.set(node.id, asset)
  })
  const nodes = document.nodes.map(node => {
    if (!targetIds.has(node.id)) return node
    const asset = assetByNode.get(node.id)
    if (asset === undefined) return { ...node, metadata: { ...nodeMetadataOf(node), status: 'error' as const, error: '生成失败' } }
    const { error: _previousError, ...metadata } = nodeMetadataOf(node)
    return { ...node, metadata: { ...metadata, status: 'success' as const, asset } }
  })
  const last = targets[targets.length - 1]!
  const lastMeta = nodeMetadataOf(last)
  const connections = [...document.connections]
  outcome.assets.slice(targets.length).forEach((asset, offset) => {
    if (asset === undefined) return
    const id = createNodeId()
    nodes.push({
      id, type: 'image', title: '图片节点',
      x: Math.round(last.x), y: Math.round(last.y + (targets.length + offset) * (last.height + CONFIG_RESULT_GAP_Y)),
      width: last.width, height: last.height,
      metadata: {
        status: 'success', asset, taskId: outcome.taskId,
        ...(lastMeta.sourceNodeId === undefined ? {} : { sourceNodeId: lastMeta.sourceNodeId }),
        ...(lastMeta.prompt === undefined ? {} : { prompt: lastMeta.prompt }),
        ...(lastMeta.model === undefined ? {} : { model: lastMeta.model }),
        ...(lastMeta.channelId === undefined ? {} : { channelId: lastMeta.channelId }),
        ...(lastMeta.size === undefined ? {} : { size: lastMeta.size }),
        ...(lastMeta.quality === undefined ? {} : { quality: lastMeta.quality }),
      },
    })
    if (lastMeta.sourceNodeId !== undefined) connections.push({ id: createEdgeId(), fromNodeId: lastMeta.sourceNodeId, toNodeId: id })
  })
  return { ...document, nodes, connections }
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Merge two versions of the same node: start from base, take each side's non-conflicting change; conflicts prefer remote. */
function mergeNode(base: CanvasNode | undefined, local: CanvasNode | undefined, remote: CanvasNode | undefined): CanvasNode | undefined {
  if (jsonEqual(local, remote)) return local
  if (jsonEqual(local, base)) return remote
  if (jsonEqual(remote, base)) return local
  if (local === undefined) return remote
  if (remote === undefined) return local
  if (base === undefined) return remote
  const merged: CanvasNode = { ...remote }
  for (const key of Object.keys(local) as Array<keyof CanvasNode>) {
    if (key === 'metadata') continue
    if (jsonEqual(local[key], remote[key])) continue
    if (jsonEqual(local[key], base[key])) continue
    // Only local changed this top-level field (title/position/size): prefer the user's direct edit.
    ;(merged as unknown as Record<string, unknown>)[key] = local[key]
  }
  const baseMeta = nodeMetadataOf(base)
  const localMeta = nodeMetadataOf(local)
  const remoteMeta = nodeMetadataOf(remote)
  const mergedMeta: CanvasNodeMetadata = { ...remoteMeta }
  for (const key of new Set([...Object.keys(localMeta), ...Object.keys(remoteMeta)]) as Set<keyof CanvasNodeMetadata>) {
    const lv = localMeta[key]
    const rv = remoteMeta[key]
    const bv = baseMeta[key]
    if (jsonEqual(lv, rv)) continue
    if (jsonEqual(lv, bv)) { (mergedMeta as Record<string, unknown>)[key] = rv; continue }
    if (jsonEqual(rv, bv)) { (mergedMeta as Record<string, unknown>)[key] = lv; continue }
    // Both sides changed the same metadata field: keep remote except for local-only UI text fields.
    if (key === 'text' || key === 'fontSize' || key === 'bold' || key === 'color') (mergedMeta as Record<string, unknown>)[key] = lv
  }
  return { ...merged, metadata: mergedMeta }
}

/**
 * Three-way merge used when the browser autosaves after a host background edit
 * (or another window saved): local UI edits and remote canvas edits are both kept
 * when they touch different nodes/fields. Same-field conflicts prefer remote
 * except for local text style fields; hard node-edit conflicts prefer local.
 */
export function mergeCanvasDocuments(base: CanvasDocument, local: CanvasDocument, remote: CanvasDocument): CanvasDocument {
  const baseNodes = new Map(base.nodes.map(node => [node.id, node]))
  const localNodes = new Map(local.nodes.map(node => [node.id, node]))
  const remoteNodes = new Map(remote.nodes.map(node => [node.id, node]))
  const ids: string[] = []
  for (const id of [...local.nodes.map(n => n.id), ...remote.nodes.map(n => n.id)]) {
    if (!ids.includes(id)) ids.push(id)
  }
  const nodes: CanvasNode[] = []
  for (const id of ids) {
    const merged = mergeNode(baseNodes.get(id), localNodes.get(id), remoteNodes.get(id))
    if (merged !== undefined) nodes.push(merged)
  }
  const nodeIds = new Set(nodes.map(node => node.id))
  const edgeKey = (edge: CanvasConnection): string => `${edge.fromNodeId}\u0000${edge.toNodeId}`
  const baseEdges = new Map(base.connections.map(edge => [edgeKey(edge), edge]))
  const localEdges = new Map(local.connections.map(edge => [edgeKey(edge), edge]))
  const remoteEdges = new Map(remote.connections.map(edge => [edgeKey(edge), edge]))
  const edgeKeys: string[] = []
  for (const key of [...local.connections.map(edgeKey), ...remote.connections.map(edgeKey)]) if (!edgeKeys.includes(key)) edgeKeys.push(key)
  const connections: CanvasConnection[] = []
  for (const key of edgeKeys) {
    const bv = baseEdges.get(key); const lv = localEdges.get(key); const rv = remoteEdges.get(key)
    let chosen: CanvasConnection | undefined
    if (lv !== undefined && rv !== undefined) chosen = lv
    else if (lv === undefined && rv === undefined) chosen = undefined
    else if (jsonEqual(lv, bv)) chosen = rv
    else if (jsonEqual(rv, bv)) chosen = lv
    else chosen = lv ?? rv
    if (chosen !== undefined && nodeIds.has(chosen.fromNodeId) && nodeIds.has(chosen.toNodeId)) connections.push(chosen)
  }
  const pick = <T>(b: T, l: T, r: T, preferLocalOnConflict: boolean): T => {
    if (jsonEqual(l, r)) return l
    if (jsonEqual(l, b)) return r
    if (jsonEqual(r, b)) return l
    return preferLocalOnConflict ? l : r
  }
  // Local viewport pan/zoom should never be discarded by a remote content edit.
  const viewport = pick(base.viewport, local.viewport, remote.viewport, true)
  const title = pick(base.title, local.title, remote.title, false)
  const background = pick(base.background, local.background, remote.background, false)
  return {
    ...remote,
    title,
    background,
    viewport,
    nodes,
    connections,
    revision: Math.max(local.revision, remote.revision),
  }
}
