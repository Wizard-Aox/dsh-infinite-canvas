/**
 * Agent-facing canvas editing tools. The browser canvas is the source of
 * truth; these tools validate against its reported presence snapshot, queue a
 * command on CanvasPresence, and wait for the open canvas to apply it inside
 * the normal undo/autosave flow.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { canvasStore } from './canvas-store.ts'
import type { CanvasPresence } from './canvas-presence.ts'
import { ImageGenError } from './engine.ts'
import type { ImageGenerationRuntime } from './generation-runtime.ts'
import { imageDimensions } from './image-dimensions.ts'
import { detectImageMime } from './image-format.ts'
import type { CanvasNode, GeneratedImage } from './protocol.ts'

export interface CanvasEditingToolOptions {
  presence: CanvasPresence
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
  message: string
}

interface CanvasConnectResult {
  connection_id: string
  from_node_id: string
  to_node_id: string
  message: string
}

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
    message: { type: 'string', required: true },
  },
} as const

function requirePresence(presence: CanvasPresence) {
  const snapshot = presence.read()
  if (snapshot === null) {
    throw new ImageGenError('The canvas is not open in the DSH window. Open the infinite canvas and try again.', 'canvas-not-open')
  }
  return snapshot
}

function generatedImageOf(taskImages: readonly GeneratedImage[] | undefined, index: number): GeneratedImage {
  const images = taskImages ?? []
  if (!Number.isSafeInteger(index) || index < 0 || index >= images.length) {
    throw new ImageGenError(`Task image_index ${String(index)} is out of range (0-${Math.max(0, images.length - 1)}).`, 'bad-request')
  }
  return images[index]!
}

async function saveGeneratedAsset(runtime: ImageGenerationRuntime, taskId: string, imageIndex: number): Promise<Record<string, unknown>> {
  const task = runtime.queue.get(taskId)
  if (task === undefined) throw new ImageGenError(`Image generation task "${taskId}" was not found.`, 'task-not-found')
  if (task.status !== 'completed') {
    throw new ImageGenError(`Task "${taskId}" is ${task.status}; wait for canvas_get_task to report completed before placing its images.`, 'task-not-completed')
  }
  const image = generatedImageOf(task.result?.images, imageIndex)
  const mime = image.mime
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) throw new ImageGenError(`Generated image MIME "${mime}" cannot be placed on the canvas.`, 'bad-image')
  const asset = await canvasStore.putImage({
    data: Buffer.from(image.b64, 'base64'),
    mime,
    width: typeof image.width === 'number' && image.width >= 1 ? image.width : 1024,
    height: typeof image.height === 'number' && image.height >= 1 ? image.height : 1024,
    origin: 'generated',
    originId: taskId,
    name: `agent-${taskId}-${imageIndex + 1}.${mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)}`,
  })
  return asset as unknown as Record<string, unknown>
}

/** Import one local raster file as a canvas image asset (for references/templates). */
async function saveLocalImageAsset(filePath: string): Promise<Record<string, unknown>> {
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
  const asset = await canvasStore.putImage({
    data: bytes,
    mime,
    width: size.width,
    height: size.height,
    origin: 'upload',
    name: basename(file),
  })
  return asset as unknown as Record<string, unknown>
}

/** Register canvas editing tools; returns an idempotent disposer. */
export function registerCanvasEditingTools(ctx: Context, options: CanvasEditingToolOptions): () => void {
  const { presence, runtime, enabled } = options
  const ensureEnabled = (): void => {
    if (!enabled()) {
      throw new ImageGenError('Agent canvas tools are disabled in Settings → Infinite canvas → General → Tool injection.', 'agent-tools-disabled')
    }
  }
  const runCommand = async (action: 'add_node' | 'update_node' | 'connect', payload: Record<string, unknown>): Promise<unknown> => {
    ensureEnabled()
    requirePresence(presence)
    try {
      return await presence.enqueueAgentCommand(action, payload)
    } catch (error) {
      if (error instanceof ImageGenError) throw error
      throw new ImageGenError(error instanceof Error ? error.message : String(error), 'canvas-command-failed')
    }
  }

  const disposers = [
    ctx.tools.register(defineTool({
      name: 'canvas_add_node',
      description: 'Add one node to the currently open infinite canvas. Supported types: text (text node with optional text/font_size/bold), config (generation config node with optional prompt/model/channel_id/size/quality/count/mode), image (exactly one of: task_id from a completed canvas_generate_image/canvas_edit_image task, source_node_id of an existing image node to duplicate, or local_path of a local PNG/JPEG/WebP/GIF file to import as a canvas asset — useful for feeding reference sheets into canvas edits), sketch (empty drawing board). Returns the new node_id and geometry. Call canvas_state first to inspect existing nodes; optional x/y are top-left world coordinates, otherwise the node is placed to the right of existing nodes. New nodes are added as an undoable canvas edit.',
      parameters: {
        type: { type: 'string', required: true, enum: ['text', 'config', 'image', 'sketch'], description: 'Node type to create.' },
        title: { type: 'string', description: 'Optional display title.' },
        x: { type: 'number', description: 'Optional top-left world X.' },
        y: { type: 'number', description: 'Optional top-left world Y.' },
        select: { type: 'boolean', description: 'Select the new node after creation. Defaults to false.' },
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
        local_path: { type: 'string', description: 'Absolute path of a local PNG/JPEG/WebP/GIF image to import as an image node (type=image); alternative to task_id/source_node_id.' },
      },
      output: {
        schema: nodeMutationResultSchema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        ensureEnabled()
        const snapshot = requirePresence(presence)
        const imageSources = [args.task_id, args.source_node_id, args.local_path].filter(value => value !== undefined).length
        if (args.type === 'image' && imageSources !== 1) {
          throw new ImageGenError('An image node needs exactly one of task_id (completed generation task), source_node_id (existing image node) or local_path (local image file).', 'bad-request')
        }
        if (args.source_node_id !== undefined) {
          const source = snapshot.document.nodes.find(node => node.id === args.source_node_id)
          if (source === undefined) throw new ImageGenError(`Source node "${args.source_node_id}" was not found.`, 'bad-request')
          if (source.metadata?.asset === undefined || source.metadata.asset.kind === 'file' || !source.metadata.asset.mime.startsWith('image/')) {
            throw new ImageGenError(`Source node "${args.source_node_id}" is not an image node.`, 'bad-request')
          }
        }
        const payload: Record<string, unknown> = {
          id: `node-agent-${randomUUID().slice(0, 8)}`,
          type: args.type,
        }
        for (const key of ['title', 'x', 'y', 'select', 'text', 'font_size', 'bold', 'prompt', 'model', 'channel_id', 'size', 'quality', 'count', 'mode', 'source_node_id'] as const) {
          if (args[key] !== undefined) payload[key] = args[key]
        }
        if (args.type === 'config' && args.count !== undefined) {
          if (!Number.isSafeInteger(args.count) || args.count < 1 || args.count > 4) throw new ImageGenError('count must be an integer from 1 to 4.', 'bad-request')
        }
        if (args.type === 'image' && args.task_id !== undefined) {
          payload.asset = await saveGeneratedAsset(runtime, args.task_id, args.image_index ?? 0)
        }
        if (args.type === 'image' && args.local_path !== undefined) {
          payload.asset = await saveLocalImageAsset(args.local_path)
        }
        const result = await runCommand('add_node', payload) as CanvasNodeMutationResult
        return result
      },
    })),
    ctx.tools.register(defineTool({
      name: 'canvas_update_node',
      description: 'Update one node on the currently open infinite canvas. Common edits: title, x, y, width, height, select. Text nodes accept text, font_size, bold. Config nodes accept prompt, model, channel_id, size, quality, count (1-4) and mode. Use canvas_state first to find node ids and current values. Edits are undoable.',
      parameters: {
        node_id: { type: 'string', required: true, description: 'Node id from canvas_state.' },
        title: { type: 'string', description: 'New display title.' },
        x: { type: 'number', description: 'New top-left world X.' },
        y: { type: 'number', description: 'New top-left world Y.' },
        width: { type: 'number', description: 'New node width.' },
        height: { type: 'number', description: 'New node height.' },
        select: { type: 'boolean', description: 'Select this node after updating it.' },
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
        const snapshot = requirePresence(presence)
        const node = snapshot.document.nodes.find(candidate => candidate.id === args.node_id)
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
        return await runCommand('update_node', payload) as CanvasNodeMutationResult
      },
    })),
    ctx.tools.register(defineTool({
      name: 'canvas_connect',
      description: 'Connect two nodes on the currently open infinite canvas with a directed edge from from_node_id to to_node_id. Use canvas_state to inspect existing nodes and edges first; duplicate edges and self-connections are rejected. The connection is an undoable canvas edit.',
      parameters: {
        from_node_id: { type: 'string', required: true, description: 'Source node id (outputs: text / image / file / config).' },
        to_node_id: { type: 'string', required: true, description: 'Target node id (for example a config node receiving references or prompt text).' },
      },
      output: {
        schema: connectResultSchema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        ensureEnabled()
        const snapshot = requirePresence(presence)
        const from: CanvasNode | undefined = snapshot.document.nodes.find(node => node.id === args.from_node_id)
        const to: CanvasNode | undefined = snapshot.document.nodes.find(node => node.id === args.to_node_id)
        if (from === undefined) throw new ImageGenError(`Source node "${args.from_node_id}" was not found.`, 'bad-request')
        if (to === undefined) throw new ImageGenError(`Target node "${args.to_node_id}" was not found.`, 'bad-request')
        if (from.id === to.id) throw new ImageGenError('Cannot connect a node to itself.', 'bad-request')
        if (snapshot.document.connections.some(edge => edge.fromNodeId === from.id && edge.toNodeId === to.id)) {
          throw new ImageGenError('These nodes are already connected.', 'bad-request')
        }
        const connectionId = `edge-agent-${randomUUID().slice(0, 8)}`
        return await runCommand('connect', {
          connection_id: connectionId,
          from_node_id: from.id,
          to_node_id: to.id,
        }) as CanvasConnectResult
      },
    })),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}
