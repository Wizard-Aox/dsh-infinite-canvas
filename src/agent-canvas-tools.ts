/**
 * Agent-facing canvas editing tools. Since v0.4 all canvas mutations and reads
 * are host-side: tools update the persisted CanvasStore document directly and
 * no longer depend on an open canvas page or its presence mirror. An optional
 * `canvas_id` chooses the target; otherwise the canvas reported by an open page
 * is preferred, falling back to the most recently updated canvas.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { canvasStore, type CanvasStore } from './canvas-store.ts'
import type { CanvasPresence } from './canvas-presence.ts'
import { ImageGenError } from './engine.ts'
import type { ImageGenerationRuntime } from './generation-runtime.ts'
import { imageDimensions } from './image-dimensions.ts'
import { detectImageMime } from './image-format.ts'
import {
  addNodeToDocument,
  connectNodesInDocument,
  updateNodeInDocument,
  usableImageAsset,
  type CanvasHostCommandAction,
} from './canvas-commands.ts'
import type { CanvasAssetRef, CanvasDocument, CanvasNode, GeneratedImage } from './protocol.ts'

export interface CanvasEditingToolOptions {
  presence?: CanvasPresence
  /** Host-persisted canvas store; this is the single source of truth for edits. */
  canvas?: CanvasStore
  runtime: ImageGenerationRuntime
  /** Live gate mirroring the `工具注入` setting; in-flight calls re-check it. */
  enabled: () => boolean
}

interface CanvasNodeMutationResult {
  node_id: string
  type: string
  title: string
  x: number
  y: number
  width: number
  height: number
  canvas_id: string
  revision: number
  message: string
}

interface CanvasConnectResult {
  connection_id: string
  from_node_id: string
  to_node_id: string
  canvas_id: string
  revision: number
  message: string
}

const canvasIdParameter = {
  type: 'string',
  description: 'Optional target canvas id. Omit to use the canvas currently open in the UI, or the most recently updated canvas when no canvas is open. Works entirely on the host store; the canvas page does not need to be open.',
} as const

const nodeMutationResultSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    node_id: { type: 'string', required: true },
    type: { type: 'string', required: true },
    title: { type: 'string', required: true },
    x: { type: 'number', required: true },
    y: { type: 'number', required: true },
    width: { type: 'number', required: true },
    height: { type: 'number', required: true },
    canvas_id: { type: 'string', required: true },
    revision: { type: 'integer', required: true },
    message: { type: 'string', required: true },
  },
} as const

const connectResultSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    connection_id: { type: 'string', required: true },
    from_node_id: { type: 'string', required: true },
    to_node_id: { type: 'string', required: true },
    canvas_id: { type: 'string', required: true },
    revision: { type: 'integer', required: true },
    message: { type: 'string', required: true },
  },
} as const

function generatedImageOf(taskImages: readonly GeneratedImage[] | undefined, index: number): GeneratedImage {
  const images = taskImages ?? []
  if (!Number.isSafeInteger(index) || index < 0 || index >= images.length) {
    throw new ImageGenError(`Task image_index ${String(index)} is out of range (0-${Math.max(0, images.length - 1)}).`, 'bad-request')
  }
  return images[index]!
}

async function saveGeneratedAsset(runtime: ImageGenerationRuntime, taskId: string, imageIndex: number): Promise<CanvasAssetRef> {
  const task = runtime.queue.get(taskId)
  if (task === undefined) throw new ImageGenError(`Image generation task "${taskId}" was not found.`, 'task-not-found')
  if (task.status !== 'completed') {
    throw new ImageGenError(`Task "${taskId}" is ${task.status}; wait for canvas_get_task to report completed before placing its images.`, 'task-not-completed')
  }
  const image = generatedImageOf(task.result?.images, imageIndex)
  const mime = image.mime
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) throw new ImageGenError(`Generated image MIME "${mime}" cannot be placed on the canvas.`, 'bad-image')
  return await canvasStore.putImage({
    data: Buffer.from(image.b64, 'base64'),
    mime,
    width: typeof image.width === 'number' && image.width >= 1 ? image.width : 1024,
    height: typeof image.height === 'number' && image.height >= 1 ? image.height : 1024,
    origin: 'generated',
    originId: taskId,
    name: `agent-${taskId}-${imageIndex + 1}.${mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)}`,
  })
}

/** Import one local raster file as a canvas image asset (for references/templates). */
async function saveLocalImageAsset(filePath: string): Promise<CanvasAssetRef> {
  const file = filePath.trim()
  if (file === '' || !isAbsolute(file)) {
    throw new ImageGenError('local_path must be an absolute path to a local PNG, JPEG, WebP or GIF image.', 'bad-request')
  }
  let bytes: Buffer
  try {
    bytes = await readFile(file)
  } catch (error) {
    throw new ImageGenError(`Cannot read local image "${file}": ${error instanceof Error ? error.message : String(error)}`, 'bad-request')
  }
  if (bytes.byteLength === 0 || bytes.byteLength > 32 * 1024 * 1024) {
    throw new ImageGenError('Local image must be between 1 byte and 32 MB.', 'bad-request')
  }
  const mime = detectImageMime(bytes)
  if (mime === undefined) throw new ImageGenError('Local image is not a supported PNG, JPEG, WebP or GIF file.', 'bad-request')
  const size = imageDimensions(bytes)
  if (size === undefined) throw new ImageGenError('Cannot determine local image dimensions.', 'bad-request')
  return await canvasStore.putImage({
    data: bytes,
    mime,
    width: size.width,
    height: size.height,
    origin: 'upload',
    name: basename(file),
  })
}

/** Resolve the target canvas on the host store: explicit id, active UI hint, then latest updated. */
export async function resolveHostCanvasDocument(
  canvas: CanvasStore,
  presence?: CanvasPresence,
  requestedId?: string,
): Promise<CanvasDocument> {
  const explicit = requestedId?.trim()
  if (explicit !== undefined && explicit !== '') {
    const found = await canvas.read(explicit)
    if (found === undefined) throw new ImageGenError(`Canvas "${explicit}" was not found.`, 'canvas-not-found')
    return found
  }
  const hint = presence?.read()?.document.id
  if (hint !== undefined) {
    const active = await canvas.read(hint)
    if (active !== undefined) return active
  }
  const projects = await canvas.list()
  if (projects.length > 0) {
    const latest = await canvas.read(projects[0]!.id)
    if (latest !== undefined) return latest
  }
  throw new ImageGenError('No canvas exists yet. Open the infinite canvas once to create one, then retry.', 'canvas-not-found')
}

/** Register background canvas editing tools; returns an idempotent disposer. */
export function registerCanvasEditingTools(ctx: Context, options: CanvasEditingToolOptions): () => void {
  const { presence, runtime, enabled } = options
  const store = options.canvas ?? canvasStore
  const ensureEnabled = (): void => {
    if (!enabled()) {
      throw new ImageGenError('Agent canvas tools are disabled in Settings → Infinite canvas → General → Tool injection.', 'agent-tools-disabled')
    }
  }
  const applyHostCommand = async (
    action: CanvasHostCommandAction,
    payload: Record<string, unknown>,
    canvasId?: string,
  ): Promise<Record<string, unknown>> => {
    ensureEnabled()
    const target = await resolveHostCanvasDocument(store, presence, canvasId)
    let lastResult: Record<string, unknown> | undefined
    let lastNode: CanvasNode | undefined
    let lastConnection: { id: string; fromNodeId: string; toNodeId: string } | undefined
    let lastMessage = ''
    try {
      const updated = await store.update(target.id, current => {
        let nextDocument: CanvasDocument
        if (action === 'add_node') {
          const applied = addNodeToDocument(current, payload)
          nextDocument = applied.document
          lastNode = applied.node
          lastMessage = applied.message
        } else if (action === 'update_node') {
          const applied = updateNodeInDocument(current, payload)
          nextDocument = applied.document
          lastNode = applied.node
          lastMessage = applied.message
        } else {
          const applied = connectNodesInDocument(current, payload)
          nextDocument = applied.document
          lastConnection = applied.connection
          lastMessage = applied.message
        }
        return nextDocument
      })
      if (action === 'connect' && lastConnection !== undefined) {
        lastResult = { connection_id: lastConnection.id, from_node_id: lastConnection.fromNodeId, to_node_id: lastConnection.toNodeId, message: lastMessage }
      } else if (lastNode !== undefined) {
        lastResult = { node_id: lastNode.id, type: lastNode.type, title: lastNode.title, x: lastNode.x, y: lastNode.y, width: lastNode.width, height: lastNode.height, message: lastMessage }
      }
      return { ...(lastResult ?? { message: lastMessage }), canvas_id: updated.id, revision: updated.revision }
    } catch (error) {
      if (error instanceof ImageGenError) throw error
      throw new ImageGenError(error instanceof Error ? error.message : String(error), 'canvas-command-failed')
    }
  }

  const disposers = [
    ctx.tools.register(defineTool({
      name: 'canvas_add_node',
      description: 'Add one node to a canvas in the host-persisted store (works in the background even when the infinite canvas page is not open). Supported types: text (text/font_size/bold), config (generation config with prompt/model/channel_id/size/quality/count/mode), image (exactly one of task_id, source_node_id, local_path), sketch. Returns node geometry, canvas_id and new revision. Target defaults to the open/active canvas or most recently updated canvas; pass canvas_id to choose explicitly.',
      parameters: {
        type: { type: 'string', required: true, enum: ['text', 'config', 'image', 'sketch'], description: 'Node type to create.' },
        title: { type: 'string', description: 'Optional display title.' },
        x: { type: 'number', description: 'Optional top-left world X.' },
        y: { type: 'number', description: 'Optional top-left world Y.' },
        select: { type: 'boolean', description: 'Legacy UI selection flag; accepted for compatibility, ignored by background edits.' },
        text: { type: 'string', description: 'Text body for a text node.' },
        font_size: { type: 'integer', description: 'Text font size (8-96).' },
        bold: { type: 'boolean', description: 'Bold text for a text node.' },
        prompt: { type: 'string', description: 'Generation prompt for a config node.' },
        model: { type: 'string', description: 'Model alias for a config node.' },
        channel_id: { type: 'string', description: 'Channel id for a config node.' },
        size: { type: 'string', description: 'Aspect ratio for a config node, for example auto, 1:1, 16:9.' },
        quality: { type: 'string', description: 'Quality for a config node, for example auto, 1k, 2k.' },
        count: { type: 'integer', description: 'Number of images for a config node (1-4).' },
        mode: { type: 'string', enum: ['image', 'text'], description: 'Config node mode.' },
        source_node_id: { type: 'string', description: 'Existing image node id to duplicate (type=image).' },
        task_id: { type: 'string', description: 'Completed image generation task id to place as an image node (type=image).' },
        image_index: { type: 'integer', description: 'Image index inside the task result (default 0).' },
        local_path: { type: 'string', description: 'Absolute path of a local PNG/JPEG/WebP/GIF image to import as an image node (type=image).' },
        canvas_id: canvasIdParameter,
      },
      output: {
        schema: nodeMutationResultSchema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        ensureEnabled()
        const target = await resolveHostCanvasDocument(store, presence, args.canvas_id)
        const imageSources = [args.task_id, args.source_node_id, args.local_path].filter(value => value !== undefined).length
        if (args.type === 'image' && imageSources !== 1) {
          throw new ImageGenError('An image node needs exactly one of task_id (completed generation task), source_node_id (existing image node) or local_path (local image file).', 'bad-request')
        }
        if (args.count !== undefined && (!Number.isSafeInteger(args.count) || args.count < 1 || args.count > 4)) {
          throw new ImageGenError('count must be an integer from 1 to 4.', 'bad-request')
        }
        const payload: Record<string, unknown> = {
          id: `node-agent-${randomUUID().slice(0, 8)}`,
          type: args.type,
        }
        for (const key of ['title', 'x', 'y', 'select', 'text', 'font_size', 'bold', 'prompt', 'model', 'channel_id', 'size', 'quality', 'count', 'mode'] as const) {
          if (args[key] !== undefined) payload[key] = args[key]
        }
        if (args.type === 'image' && args.source_node_id !== undefined) {
          const source = target.nodes.find(node => node.id === args.source_node_id)
          if (source === undefined) throw new ImageGenError(`Source node "${args.source_node_id}" was not found.`, 'bad-request')
          const asset = usableImageAsset(source)
          if (asset === undefined) throw new ImageGenError(`Source node "${args.source_node_id}" is not an image node.`, 'bad-request')
          payload.asset = asset
        }
        if (args.type === 'image' && args.task_id !== undefined) payload.asset = await saveGeneratedAsset(runtime, args.task_id, args.image_index ?? 0)
        if (args.type === 'image' && args.local_path !== undefined) payload.asset = await saveLocalImageAsset(args.local_path)
        return await applyHostCommand('add_node', payload, target.id) as unknown as CanvasNodeMutationResult
      },
    })),
    ctx.tools.register(defineTool({
      name: 'canvas_update_node',
      description: 'Update one node in a host-persisted canvas (works in the background even when the canvas page is not open). Common edits: title, x, y, width, height. Text nodes accept text, font_size, bold. Config nodes accept prompt, model, channel_id, size, quality, count (1-4), mode. Use canvas_state to find node ids and current values. Returns canvas_id and the new revision.',
      parameters: {
        node_id: { type: 'string', required: true, description: 'Node id from canvas_state.' },
        canvas_id: canvasIdParameter,
        title: { type: 'string', description: 'New display title.' },
        x: { type: 'number', description: 'New top-left world X.' },
        y: { type: 'number', description: 'New top-left world Y.' },
        width: { type: 'number', description: 'New node width.' },
        height: { type: 'number', description: 'New node height.' },
        select: { type: 'boolean', description: 'Legacy UI selection flag; accepted for compatibility, ignored by background edits.' },
        text: { type: 'string', description: 'New text for a text node.' },
        font_size: { type: 'integer', description: 'Text font size (8-96).' },
        bold: { type: 'boolean', description: 'Bold text.' },
        prompt: { type: 'string', description: 'New prompt for a config node.' },
        model: { type: 'string', description: 'New model alias for a config node.' },
        channel_id: { type: 'string', description: 'New channel id for a config node.' },
        size: { type: 'string', description: 'New aspect ratio for a config node.' },
        quality: { type: 'string', description: 'New quality for a config node.' },
        count: { type: 'integer', description: 'Image count 1-4 for a config node.' },
        mode: { type: 'string', enum: ['image', 'text'], description: 'New config node mode.' },
      },
      output: {
        schema: nodeMutationResultSchema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        ensureEnabled()
        const target = await resolveHostCanvasDocument(store, presence, args.canvas_id)
        const node = target.nodes.find(candidate => candidate.id === args.node_id)
        if (node === undefined) throw new ImageGenError(`Canvas node "${args.node_id}" was not found.`, 'bad-request')
        const textFields = args.text !== undefined || args.font_size !== undefined || args.bold !== undefined
        if (textFields && node.type !== 'text') throw new ImageGenError('text, font_size and bold can only update a text node.', 'bad-request')
        const configFields = args.prompt !== undefined || args.model !== undefined || args.channel_id !== undefined || args.size !== undefined || args.quality !== undefined || args.count !== undefined || args.mode !== undefined
        if (configFields && node.type !== 'config') throw new ImageGenError('prompt, model, channel_id, size, quality, count and mode can only update a config node.', 'bad-request')
        if (args.count !== undefined && (!Number.isSafeInteger(args.count) || args.count < 1 || args.count > 4)) {
          throw new ImageGenError('count must be an integer from 1 to 4.', 'bad-request')
        }
        const payload: Record<string, unknown> = { node_id: args.node_id }
        for (const key of ['title', 'x', 'y', 'width', 'height', 'select', 'text', 'font_size', 'bold', 'prompt', 'model', 'channel_id', 'size', 'quality', 'count', 'mode'] as const) {
          if (args[key] !== undefined) payload[key] = args[key]
        }
        return await applyHostCommand('update_node', payload, target.id) as unknown as CanvasNodeMutationResult
      },
    })),
    ctx.tools.register(defineTool({
      name: 'canvas_connect',
      description: 'Connect two nodes in a host-persisted canvas with a directed edge from_node_id → to_node_id (works in the background even when the canvas page is not open). Duplicate edges and self-connections are rejected. Use canvas_state to inspect node ids and existing edges. Returns canvas_id and the new revision.',
      parameters: {
        from_node_id: { type: 'string', required: true, description: 'Source node id (outputs: text / image / file / config).' },
        to_node_id: { type: 'string', required: true, description: 'Target node id (for example a config node receiving references or prompt text).' },
        canvas_id: canvasIdParameter,
      },
      output: {
        schema: connectResultSchema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        ensureEnabled()
        const payload: Record<string, unknown> = {
          connection_id: `edge-agent-${randomUUID().slice(0, 8)}`,
          from_node_id: args.from_node_id,
          to_node_id: args.to_node_id,
        }
        return await applyHostCommand('connect', payload, args.canvas_id) as unknown as CanvasConnectResult
      },
    })),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}
