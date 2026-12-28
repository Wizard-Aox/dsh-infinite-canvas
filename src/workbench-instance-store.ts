/**
 * Host-persisted layer-workbench instances.
 *
 * Instances are the workbench's counterpart to canvas pages: an independent
 * list/create/read/save/remove/favorite lifecycle with revision checks and
 * atomic JSON writes. Their immutable image assets stay in the canvas asset
 * store, so workbench recipes and canvas nodes share the same asset refs.
 */

import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type {
  CanvasAssetRef, WorkbenchInstanceAppendResult, WorkbenchInstanceDocument, WorkbenchInstanceSummary,
} from './protocol.ts'
import { isRecipeAssetRef } from './poster.ts'
import { imageDataRoot } from './image-storage-path.ts'
import {
  MAX_WORKBENCH_LAYERS, appendWorkbenchImageAssets, createEmptyWorkbenchDocument, isWorkbenchDocument,
  promoteWorkbenchBackground,
  summarizeWorkbenchInstance, type WorkbenchDocument,
} from './workbench.ts'

export const DEFAULT_WORKBENCH_INSTANCE_TITLE = '实例'

/** Raised when another tab or the external append path saved a newer revision. */
export class WorkbenchInstanceConflictError extends Error {
  readonly code = 'workbench-instance-conflict'
  constructor() {
    super('实例已在其他窗口更新，请重新加载后再保存。')
    this.name = 'WorkbenchInstanceConflictError'
  }
}

/** Raised when an external append would exceed the 40-layer workbench bound. */
export class WorkbenchInstanceCapacityError extends Error {
  readonly code = 'workbench-instance-full'
  readonly remaining: number
  readonly requested: number
  constructor(remaining: number, requested: number) {
    super(remaining === 0
      ? `实例图层已达上限（${MAX_WORKBENCH_LAYERS} 层）`
      : `当前实例还可添加 ${remaining} 张图片（最多 ${MAX_WORKBENCH_LAYERS} 层）`)
    this.name = 'WorkbenchInstanceCapacityError'
    this.remaining = remaining
    this.requested = requested
  }
}

/** Validate one persisted instance before it reaches the browser or disk. */
export function isWorkbenchInstanceDocument(value: unknown): value is WorkbenchInstanceDocument {
  if (value === null || typeof value !== 'object') return false
  const instance = value as Partial<WorkbenchInstanceDocument>
  return instance.version === 1
    && typeof instance.id === 'string' && instance.id.length > 0
    && typeof instance.title === 'string'
    && typeof instance.revision === 'number' && Number.isFinite(instance.revision) && instance.revision >= 1
    && typeof instance.createdAt === 'number' && Number.isFinite(instance.createdAt)
    && typeof instance.updatedAt === 'number' && Number.isFinite(instance.updatedAt)
    && isWorkbenchDocument(instance.workbench)
}

function safeId(value: string): string {
  const id = value.replace(/[^a-zA-Z0-9_-]/g, '-')
  return id === '' ? randomUUID() : id
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
  await fs.writeFile(temp, `${JSON.stringify(value)}\n`, 'utf8')
  await fs.rename(temp, file)
}

async function readJson(file: string): Promise<unknown | undefined> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as unknown } catch { return undefined }
}

let mutation: Promise<void> = Promise.resolve()

/** Serialize index/page mutations in this process, like the canvas store. */
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutation.then(operation, operation)
  mutation = next.then(() => undefined, () => undefined)
  return next
}

export class WorkbenchInstanceStore {
  private readonly root?: string

  constructor(root?: string) {
    this.root = root
  }

  private baseDir(): string {
    return this.root ?? path.join(imageDataRoot(), 'workbench')
  }

  private instancesDir(): string {
    return path.join(this.baseDir(), 'instances')
  }

  private indexPath(): string {
    return path.join(this.baseDir(), 'index.json')
  }

  private pagePath(id: string): string {
    return path.join(this.instancesDir(), `${safeId(id)}.json`)
  }

  private async readIndex(): Promise<WorkbenchInstanceSummary[]> {
    const value = await readJson(this.indexPath())
    if (value === undefined || typeof value !== 'object' || !Array.isArray((value as { instances?: unknown }).instances)) return []
    return (value as { instances: unknown[] }).instances.flatMap(item => {
      if (item === null || typeof item !== 'object') return []
      const instance = item as Record<string, unknown>
      if (!(typeof instance.id === 'string' && typeof instance.title === 'string'
        && typeof instance.revision === 'number' && typeof instance.layerCount === 'number'
        && typeof instance.createdAt === 'number' && typeof instance.updatedAt === 'number')) return []
      return [{
        id: instance.id,
        title: instance.title,
        revision: instance.revision,
        layerCount: instance.layerCount,
        createdAt: instance.createdAt,
        updatedAt: instance.updatedAt,
        ...instance.favorite === true ? { favorite: true } : {},
      }]
    })
  }

  private async writeIndex(instances: WorkbenchInstanceSummary[]): Promise<void> {
    await writeJsonAtomic(this.indexPath(), { instances })
  }

  /** List summaries in most-recently-written-first order (mirrors CanvasStore). */
  async list(): Promise<WorkbenchInstanceSummary[]> {
    return this.readIndex()
  }

  async create(title = DEFAULT_WORKBENCH_INSTANCE_TITLE, workbench?: WorkbenchDocument): Promise<WorkbenchInstanceDocument> {
    return serialize(async () => {
      if (workbench !== undefined && !isWorkbenchDocument(workbench)) throw new Error('malformed workbench document')
      const recipe = promoteWorkbenchBackground(workbench ?? createEmptyWorkbenchDocument())
      const id = randomUUID()
      const now = Date.now()
      const instance: WorkbenchInstanceDocument = {
        version: 1,
        id,
        title: title.trim() || DEFAULT_WORKBENCH_INSTANCE_TITLE,
        revision: 1,
        workbench: recipe,
        createdAt: now,
        updatedAt: now,
      }
      await writeJsonAtomic(this.pagePath(id), instance)
      const instances = await this.readIndex()
      await this.writeIndex([summarizeWorkbenchInstance(instance), ...instances])
      return instance
    })
  }

  async read(id: string): Promise<WorkbenchInstanceDocument | undefined> {
    const value = await readJson(this.pagePath(id))
    if (!isWorkbenchInstanceDocument(value)) return undefined
    // Old instances stored their first picture as a fixed background. Promote
    // it on every read so the host append path, conflict merges and the editor
    // all see the same editable bottom layer before the next save rewrites it.
    return { ...value, workbench: promoteWorkbenchBackground(value.workbench) }
  }

  async save(document: WorkbenchInstanceDocument, expectedRevision?: number): Promise<WorkbenchInstanceDocument> {
    return serialize(async () => {
      if (!isWorkbenchInstanceDocument(document)) throw new Error('malformed workbench instance')
      const normalized: WorkbenchInstanceDocument = {
        ...document,
        workbench: promoteWorkbenchBackground(document.workbench),
      }
      const current = await this.read(document.id)
      // Saving a removed instance must fail instead of silently resurrecting it
      // while an autosave request was still in flight during deletion.
      if (current === undefined) throw new Error('实例不存在')
      if (current !== undefined && expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new WorkbenchInstanceConflictError()
      }
      const next: WorkbenchInstanceDocument = {
        ...normalized,
        title: normalized.title.trim() || DEFAULT_WORKBENCH_INSTANCE_TITLE,
        revision: Math.max(current?.revision ?? 0, normalized.revision) + 1,
        updatedAt: Date.now(),
      }
      await writeJsonAtomic(this.pagePath(next.id), next)
      const instances = await this.readIndex()
      const favorite = instances.find(item => item.id === next.id)?.favorite === true
      await this.writeIndex([summarizeWorkbenchInstance(next, favorite), ...instances.filter(item => item.id !== next.id)])
      return next
    })
  }

  /**
   * Revision-safe mutation: retry the pure updater against a newer snapshot if
   * another writer moved the revision between read and save.
   */
  async update(
    id: string,
    updater: (current: WorkbenchInstanceDocument) => WorkbenchInstanceDocument | Promise<WorkbenchInstanceDocument>,
    options: { attempts?: number } = {},
  ): Promise<WorkbenchInstanceDocument> {
    const attempts = Math.max(1, Math.floor(options.attempts ?? 12))
    let lastConflict: unknown
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const current = await this.read(id)
      if (current === undefined) throw new Error('实例不存在')
      const candidate = await updater(current)
      if (candidate === current) return current
      try {
        return await this.save(candidate, current.revision)
      } catch (error) {
        if (!(error instanceof WorkbenchInstanceConflictError)) throw error
        lastConflict = error
      }
    }
    throw lastConflict instanceof Error ? lastConflict : new WorkbenchInstanceConflictError()
  }

  async setFavorite(id: string, favorite: boolean): Promise<WorkbenchInstanceSummary[]> {
    return serialize(async () => {
      const instances = await this.readIndex()
      if (!instances.some(item => item.id === id)) throw new Error('实例不存在')
      const next = instances.map(item => item.id === id
        ? { ...item, ...favorite ? { favorite: true } : { favorite: undefined } }
        : item)
      await this.writeIndex(next)
      return next
    })
  }

  async remove(id: string): Promise<WorkbenchInstanceSummary[]> {
    return serialize(async () => {
      try { await fs.rm(this.pagePath(id), { force: true }) } catch { /* best effort */ }
      const instances = (await this.readIndex()).filter(item => item.id !== id)
      await this.writeIndex(instances)
      return instances
    })
  }

  /**
   * Append external canvas assets as image layers to a stored instance. The
   * whole batch is validated before mutation: unsupported file assets or an
   * overflow request leave the stored instance untouched. Optimistic retries
   * let an external add safely race with a workbench autosave.
   */
  async appendAssets(id: string, assets: readonly CanvasAssetRef[]): Promise<WorkbenchInstanceAppendResult> {
    if (!Array.isArray(assets) || assets.length === 0) throw new Error('至少需要一张图片')
    if (!assets.every(asset => isRecipeAssetRef(asset) && asset.kind !== 'file')) {
      throw new Error('只能添加已保存到画布存储的图片')
    }
    const entries = assets.map(asset => ({
      id: `layer-${randomUUID()}`,
      asset,
      name: asset.name,
    }))
    const instance = await this.update(id, current => {
      const remaining = MAX_WORKBENCH_LAYERS - current.workbench.layers.length
      if (entries.length > remaining) throw new WorkbenchInstanceCapacityError(remaining, entries.length)
      const result = appendWorkbenchImageAssets(current.workbench, entries)
      if (result.addedIds.length !== entries.length) throw new Error('无法追加全部图片图层')
      return { ...current, workbench: result.document }
    })
    return { instance, addedLayerIds: entries.map(entry => entry.id) }
  }
}

export const workbenchInstanceStore = new WorkbenchInstanceStore()
