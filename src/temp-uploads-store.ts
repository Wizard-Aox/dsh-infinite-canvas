/**
 * Temporary upload area for the image manager. Images uploaded from the local
 * machine live here until the user moves them into a gallery folder or deletes
 * them; the index is host-persisted so the staging area survives a reload.
 *
 * The store is framework-free (node:fs only) and serializes index mutations,
 * mirroring the history/gallery stores.
 */

import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { TEMP_UPLOAD_API, type TempUploadedImage } from './protocol.ts'
import { imageDataRoot } from './image-storage-path.ts'

function tempDir(): string { return path.join(imageDataRoot(), 'temp-uploads') }
function indexPath(): string { return path.join(tempDir(), 'index.json') }
function imagesDir(): string { return path.join(tempDir(), 'images') }

interface StoredTempImage {
  id: string
  name: string
  mime: string
  width: number
  height: number
  bytes: number
  createdAt: number
  file: string
}

interface IndexFile {
  images: StoredTempImage[]
}

let pendingMutation: Promise<void> = Promise.resolve()
function mutateTemp<T>(operation: () => Promise<T>): Promise<T> {
  const next = pendingMutation.then(operation, operation)
  pendingMutation = next.then(() => undefined, () => undefined)
  return next
}

function extensionOf(mime: string): string {
  switch (mime.split(';')[0]!.trim().toLowerCase()) {
    case 'image/jpeg': return 'jpg'
    case 'image/webp': return 'webp'
    case 'image/gif': return 'gif'
    default: return 'png'
  }
}

function mimeOfFile(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    default: return 'image/png'
  }
}

function isStoredImage(value: unknown): value is StoredTempImage {
  if (value === null || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && item.id !== ''
    && typeof item.name === 'string'
    && typeof item.mime === 'string'
    && typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
    && typeof item.height === 'number' && Number.isFinite(item.height) && item.height > 0
    && typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes >= 0
    && typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
    && typeof item.file === 'string'
    && /^[a-zA-Z0-9][a-zA-Z0-9-]*\.(png|jpg|jpeg|webp|gif)$/.test(item.file)
}

function toWire(item: StoredTempImage): TempUploadedImage {
  return {
    id: item.id,
    name: item.name,
    mime: item.mime,
    width: item.width,
    height: item.height,
    bytes: item.bytes,
    createdAt: item.createdAt,
    url: `${TEMP_UPLOAD_API.image}/${encodeURIComponent(item.file)}`,
  }
}

async function readIndex(): Promise<IndexFile> {
  let raw: string
  try {
    raw = await fs.readFile(indexPath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { images: [] }
    throw error
  }
  try {
    const parsed = JSON.parse(raw) as { images?: unknown }
    return { images: Array.isArray(parsed.images) ? parsed.images.filter(isStoredImage) : [] }
  } catch {
    return { images: [] }
  }
}

async function writeIndex(index: IndexFile): Promise<void> {
  await fs.mkdir(imagesDir(), { recursive: true })
  const tmp = `${indexPath()}.tmp-${process.pid}`
  try {
    await fs.writeFile(tmp, JSON.stringify(index), 'utf8')
    await fs.rename(tmp, indexPath())
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/** List staged images newest first. */
export async function listTempUploads(): Promise<TempUploadedImage[]> {
  return (await readIndex()).images.map(toWire)
}

/** Append uploaded images to the temporary area. */
export async function addTempUploads(inputs: ReadonlyArray<{ data: Uint8Array; mime: string; name?: string; width: number; height: number }>): Promise<TempUploadedImage[]> {
  return mutateTemp(async () => {
    const index = await readIndex()
    await fs.mkdir(imagesDir(), { recursive: true })
    const written: Array<{ stored: StoredTempImage; fullPath: string }> = []
    try {
      for (const input of inputs) {
        const id = randomUUID()
        const file = `${id}.${extensionOf(input.mime)}`
        const fullPath = path.join(imagesDir(), file)
        await fs.writeFile(fullPath, input.data)
        const rawName = (input.name ?? '').replace(/[\\/\u0000-\u001f]/g, ' ').trim()
        const name = rawName === '' ? ttUploadedImageName(file) : rawName.slice(0, 160)
        const stored: StoredTempImage = {
          id,
          name,
          mime: input.mime,
          width: Math.max(1, Math.round(input.width)),
          height: Math.max(1, Math.round(input.height)),
          bytes: input.data.byteLength,
          createdAt: Date.now(),
          file,
        }
        written.push({ stored, fullPath })
        index.images.unshift(stored)
      }
      await writeIndex(index)
    } catch (error) {
      for (const item of written) await fs.rm(item.fullPath, { force: true }).catch(() => {})
      throw error
    }
    return index.images.map(toWire)
  })
}

function ttUploadedImageName(fallback: string): string {
  return `upload-${fallback.replace(/\.[^.]+$/, '')}`
}

/** Remove staged images and their files. Missing ids are ignored. */
export async function removeTempUploads(ids: readonly string[]): Promise<TempUploadedImage[]> {
  return mutateTemp(async () => {
    const index = await readIndex()
    const removeIds = new Set(ids.filter(id => typeof id === 'string' && id !== ''))
    const removed = index.images.filter(item => removeIds.has(item.id))
    if (removed.length === 0) return index.images.map(toWire)
    index.images = index.images.filter(item => !removeIds.has(item.id))
    await writeIndex(index)
    for (const item of removed) await fs.rm(path.join(imagesDir(), item.file), { force: true }).catch(() => {})
    return index.images.map(toWire)
  })
}

/** Read one staged image by its validated file name. */
export async function readTempUpload(file: string): Promise<{ data: Buffer; mime: string } | undefined> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*\.(png|jpg|jpeg|webp|gif)$/.test(file)) return undefined
  try {
    const data = await fs.readFile(path.join(imagesDir(), file))
    return { data, mime: mimeOfFile(file) }
  } catch {
    return undefined
  }
}
