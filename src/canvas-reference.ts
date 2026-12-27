/**
 * Pure encoding/builders for "reference a canvas node in a conversation".
 *
 * The conversation composer stores an atomic reference chip whose `source` is
 * `infinite-canvas-node` and whose `ref` is the small JSON payload produced by
 * encodeCanvasNodeRef(). When the user finally sends that conversation message,
 * the input-trigger codec calls buildCanvasNodeReferenceText() with the fresh
 * canvas document so the model receives the node's current content rather than
 * a stale insertion-time snapshot.
 */
import type { CanvasDocument, CanvasNode } from './protocol.ts'

/** Unique input-trigger source name / draft chip source. */
export const CANVAS_REFERENCE_SOURCE = 'infinite-canvas-node'
export const CANVAS_NODE_REFERENCE_MAX_CHARS = 12_000
export const CANVAS_FILE_PREVIEW_REFERENCE_MAX_CHARS = 4_000

export type CanvasNodeReferenceErrorCode = 'invalid-ref' | 'node-missing'

export class CanvasNodeReferenceError extends Error {
  readonly code: CanvasNodeReferenceErrorCode

  constructor(code: CanvasNodeReferenceErrorCode) {
    super(code)
    this.name = 'CanvasNodeReferenceError'
    this.code = code
  }
}

export interface CanvasNodeRefPayload {
  canvasId: string
  nodeId: string
}

/** Encode the canvas + node identity stored in a persisted draft chip. */
export function encodeCanvasNodeRef(canvasId: string, nodeId: string): string {
  return JSON.stringify({ v: 1, canvasId, nodeId })
}

/** Parse a persisted chip payload; malformed or empty values return undefined. */
export function decodeCanvasNodeRef(ref: string): CanvasNodeRefPayload | undefined {
  try {
    const parsed = JSON.parse(ref) as { v?: unknown; canvasId?: unknown; nodeId?: unknown } | null
    if (parsed === null || parsed.v !== 1) return undefined
    if (typeof parsed.canvasId !== 'string' || parsed.canvasId.trim() === '') return undefined
    if (typeof parsed.nodeId !== 'string' || parsed.nodeId.trim() === '') return undefined
    return { canvasId: parsed.canvasId, nodeId: parsed.nodeId }
  } catch {
    return undefined
  }
}

/** Short human-facing label shown inside the conversation composer chip. */
export function canvasReferenceChipLabel(canvasTitle: string, nodeTitle: string): string {
  const title = nodeTitle.trim() === '' ? '未命名节点' : nodeTitle.trim()
  const canvas = canvasTitle.trim()
  return canvas === '' ? `画布节点：${title}` : `画布「${canvas}」· ${title}`
}

/** Clipboard / plain-text projection used by the conversation draft model. */
export function canvasReferenceClipboardText(ref: string): string {
  const payload = decodeCanvasNodeRef(ref)
  return payload === undefined ? '@canvas-node' : `@canvas-node:${payload.nodeId}`
}

function truncateReferenceText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n…（原文 ${value.length} 字符，已截断；完整内容请在无限画布中查看该节点）`
}

function nodeTypeLabel(node: CanvasNode): string {
  switch (node.type) {
    case 'image': return '图片节点'
    case 'text': return '文本节点'
    case 'config': return '生成配置节点'
    case 'file': return '文件节点'
    default: return String(node.type)
  }
}

/**
 * Build the text block inserted into the user's message when a referenced
 * canvas node is finally sent to a conversation. Throws node-missing if the
 * node disappeared after the chip was inserted; the codec turns that into a
 * clear send-time error instead of silently dropping the reference.
 */
export function buildCanvasNodeReferenceText(document: CanvasDocument, nodeId: string): string {
  const node = document.nodes.find(item => item.id === nodeId)
  if (node === undefined) throw new CanvasNodeReferenceError('node-missing')
  const metadata = node.metadata ?? {}
  const canvasTitle = document.title.trim() === '' ? '未命名画布' : document.title.trim()
  const nodeTitle = node.title.trim() === '' ? '未命名节点' : node.title.trim()
  const lines: string[] = [
    '[无限画布节点引用]',
    `画布：${canvasTitle}`,
    `canvas_id：${document.id}`,
    `节点：${nodeTitle}`,
    `node_id：${node.id}`,
    `节点类型：${nodeTypeLabel(node)}（${node.type}）`,
  ]

  if (node.type === 'text') {
    const text = typeof metadata.text === 'string' ? metadata.text.trim() : ''
    lines.push('', '节点文本内容：', text === '' ? '（空文本节点）' : truncateReferenceText(text, CANVAS_NODE_REFERENCE_MAX_CHARS))
  } else if (node.type === 'config') {
    const prompt = typeof metadata.prompt === 'string' ? metadata.prompt.trim() : ''
    lines.push('', '节点提示词：', prompt === '' ? '（空提示词）' : truncateReferenceText(prompt, CANVAS_NODE_REFERENCE_MAX_CHARS))
    const settings = [
      `模型=${typeof metadata.model === 'string' && metadata.model.trim() !== '' ? metadata.model.trim() : '默认'}`,
      `模式=${metadata.mode ?? 'image'}`,
      `画幅=${typeof metadata.size === 'string' && metadata.size.trim() !== '' ? metadata.size.trim() : 'auto'}`,
      `质量=${typeof metadata.quality === 'string' && metadata.quality.trim() !== '' ? metadata.quality.trim() : 'auto'}`,
      `张数=${metadata.count ?? 1}`,
    ]
    lines.push('', `生成配置：${settings.join('；')}`)
    if (metadata.error !== undefined && metadata.error !== '') lines.push(`节点状态：error（${metadata.error}）`)
  } else if (node.type === 'image') {
    const asset = metadata.asset
    lines.push('', `图片状态：${metadata.status ?? 'idle'}`)
    if (asset !== undefined && asset.url !== '') {
      const name = asset.name !== undefined && asset.name !== '' ? `；文件名=${asset.name}` : ''
      lines.push(`图片信息：${asset.width}×${asset.height}；${asset.mime}；${asset.bytes} 字节；asset_id=${asset.assetId}${name}`)
    } else {
      lines.push('图片信息：该节点当前没有可用图片资源')
    }
    if (metadata.sketch !== undefined) lines.push('附带信息：该节点是草图板，草绘笔画保存在画布节点中。')
    const prompt = typeof metadata.prompt === 'string' ? metadata.prompt.trim() : ''
    if (prompt !== '') lines.push('', '节点提示词：', truncateReferenceText(prompt, CANVAS_NODE_REFERENCE_MAX_CHARS))
    if (metadata.error !== undefined && metadata.error !== '') lines.push(`错误信息：${metadata.error}`)
    lines.push('', `说明：图片像素内容不包含在这段文字中。请调用 canvas_view 工具（传入 canvas_id="${document.id}"，node_ids=["${node.id}"]）查看该节点的最新图像；需要周边节点、连线或生成信息时调用 canvas_state（传入 canvas_id="${document.id}"）。`)
  } else if (node.type === 'file') {
    const asset = metadata.asset
    if (asset !== undefined && asset.url !== '') {
      const name = asset.name !== undefined && asset.name !== '' ? asset.name : nodeTitle
      lines.push('', `文件信息：${name}；${asset.mime}；${asset.bytes} 字节；asset_id=${asset.assetId}${asset.kind !== undefined ? `；kind=${asset.kind}` : ''}`)
      const preview = typeof asset.textPreview === 'string' ? asset.textPreview.trim() : ''
      if (preview !== '') lines.push('', '文件文本预览（可能已截断）：', truncateReferenceText(preview, CANVAS_FILE_PREVIEW_REFERENCE_MAX_CHARS))
    } else {
      lines.push('', '文件信息：该节点当前没有可用文件资源')
    }
    lines.push('', `说明：如需完整文件内容，请调用 canvas_state（传入 canvas_id="${document.id}"）查看该节点及其周边信息；不要凭空编造未展示的内容。`)
  }

  lines.push(
    '',
    '使用说明：以上是用户从无限画布引用的节点上下文。请结合用户随后提出的要求使用这些信息；需要最新内容或图像时，以 canvas_state / canvas_view 工具读取到的结果为准。',
    '[/无限画布节点引用]',
  )
  return lines.join('\n')
}
