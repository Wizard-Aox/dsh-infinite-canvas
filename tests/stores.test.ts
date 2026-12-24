/**
 * Store-level regression tests. Runs against an isolated temporary data root,
 * so it never touches the user's real gallery, history or temporary uploads.
 *
 * Run with: pnpm test
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImageDataRoot } from '../src/image-storage-path.ts'
import {
  appendGallery, listGalleryContents, removeGallery, updateGalleryFolders, updateGalleryImages,
} from '../src/gallery-store.ts'
import { appendHistory, listHistory, removeHistoryImages } from '../src/history-store.ts'
import { addTempUploads, listTempUploads, readTempUpload, removeTempUploads } from '../src/temp-uploads-store.ts'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-canvas-stores-'))
setImageDataRoot(root)
// Smallest valid 1x1 PNG; these stores never decode pixels, only persist bytes.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function entryInput(id: string, count: number): Parameters<typeof appendHistory>[0] {
  return {
    id,
    createdAt: 1000,
    mode: 'text',
    model: 'test-model',
    prompt: `prompt-${id}`,
    size: 'auto',
    quality: 'auto',
    detail: '',
    n: count,
    images: Array.from({ length: count }, () => ({ b64: PNG, mime: 'image/png', width: 1, height: 1 })),
  }
}

try {
  // 1. Nested folders: create, duplicate sibling check, rename, delete-with-promotion.
  const rootA = await updateGalleryFolders({ action: 'create', name: 'A', parentId: null })
  assert.equal(rootA.folder?.parentId, undefined, 'root folder has no parent')
  const folderA = rootA.folder!.id
  const childB = (await updateGalleryFolders({ action: 'create', name: 'B', parentId: folderA })).folder!
  const grandChildC = (await updateGalleryFolders({ action: 'create', name: 'C', parentId: childB.id })).folder!
  assert.equal(childB.parentId, folderA)
  assert.equal(grandChildC.parentId, childB.id)

  await assert.rejects(() => updateGalleryFolders({ action: 'create', name: 'C', parentId: childB.id }), 'duplicate sibling name rejected')
  const sameNameOtherParent = await updateGalleryFolders({ action: 'create', name: 'C', parentId: folderA })
  assert.equal(sameNameOtherParent.folder?.name, 'C', 'same name allowed under another parent')
  await updateGalleryFolders({ action: 'remove', folderId: sameNameOtherParent.folder!.id })

  const renamed = await updateGalleryFolders({ action: 'rename', folderId: grandChildC.id, name: 'C2' })
  assert.equal(renamed.folders.find(folder => folder.id === grandChildC.id)?.name, 'C2')

  // 2. Gallery: multi-image entry split when only one image moves, then remove that image only.
  const appended = await appendGallery(entryInput('g1', 2), { folderId: grandChildC.id, tags: [] })
  assert.equal(appended.added, true)
  let gallery = await listGalleryContents()
  assert.equal(gallery.entries.length, 1)
  assert.equal(gallery.entries[0]!.folderId, grandChildC.id)
  assert.equal(gallery.entries[0]!.images.length, 2)

  gallery = await updateGalleryImages({ action: 'move', folderId: folderA, images: [{ entryId: gallery.entries[0]!.id, imageIndex: 0 }] })
  assert.equal(gallery.entries.length, 2, 'partial move splits the entry')
  const movedEntry = gallery.entries.find(entry => entry.folderId === folderA)
  const remainingEntry = gallery.entries.find(entry => entry.folderId === grandChildC.id)
  assert.equal(movedEntry?.images.length, 1)
  assert.equal(remainingEntry?.images.length, 1)
  assert.notEqual(movedEntry!.images[0]!.url, remainingEntry!.images[0]!.url, 'split images keep distinct files')

  gallery = await updateGalleryImages({ action: 'remove', images: [{ entryId: movedEntry!.id, imageIndex: 0 }] })
  assert.equal(gallery.entries.length, 1, 'removing moved image leaves remaining entry intact')
  assert.equal(gallery.entries[0]!.folderId, grandChildC.id)

  // Deleting a middle folder promotes its children (and their entries stay inside).
  await updateGalleryFolders({ action: 'remove', folderId: childB.id })
  gallery = await listGalleryContents()
  assert.equal(gallery.folders.find(folder => folder.id === grandChildC.id)?.parentId, folderA)
  assert.equal(gallery.entries[0]!.folderId, grandChildC.id)

  // Moving all remaining images to the root only changes the folder label.
  gallery = await updateGalleryImages({ action: 'move', folderId: null, images: [{ entryId: gallery.entries[0]!.id, imageIndex: 0 }] })
  assert.equal(gallery.entries[0]!.folderId, undefined)
  await removeGallery(gallery.entries[0]!.id)

  // Renaming one image of a multi-image entry splits its title onto a new
  // entry without touching the sibling image; a single-image entry renames in place.
  await appendGallery(entryInput('g2', 2), { folderId: folderA, tags: [] })
  gallery = await listGalleryContents()
  assert.equal(gallery.entries.length, 1)
  gallery = await updateGalleryImages({ action: 'rename', entryId: 'g2', imageIndex: 0, title: '  封面图  ' })
  assert.equal(gallery.entries.length, 2, 'renaming one image of a multi-image entry splits it')
  const renamedEntry = gallery.entries.find(entry => entry.title === '封面图')
  const siblingEntry = gallery.entries.find(entry => entry.id === 'g2')
  assert.ok(renamedEntry !== undefined && renamedEntry.images.length === 1)
  assert.equal(renamedEntry.folderId, folderA, 'renamed image stays in its folder')
  assert.ok(siblingEntry !== undefined && siblingEntry.title === undefined && siblingEntry.images.length === 1)
  gallery = await updateGalleryImages({ action: 'rename', entryId: renamedEntry.id, imageIndex: 0, title: '新名字' })
  assert.equal(gallery.entries.find(entry => entry.id === renamedEntry.id)?.title, '新名字')
  await assert.rejects(() => updateGalleryImages({ action: 'rename', entryId: renamedEntry.id, imageIndex: 0, title: '   ' }), 'empty image name rejected')
  await removeGallery(renamedEntry.id)
  await removeGallery(siblingEntry.id)

  // 3. History: deleting one image of a multi-image entry keeps the remaining image.
  await appendHistory(entryInput('h1', 2))
  let history = await listHistory()
  assert.equal(history.length, 1)
  assert.equal(history[0]!.images.length, 2)
  history = await removeHistoryImages([{ entryId: history[0]!.id, imageIndex: 0 }])
  assert.equal(history.length, 1)
  assert.equal(history[0]!.images.length, 1)
  history = await removeHistoryImages([{ entryId: history[0]!.id, imageIndex: 0 }])
  assert.equal(history.length, 0, 'empty history entry is removed')

  // 4. Temporary uploads: stored, readable by stored file name, removable.
  let temp = await addTempUploads([
    { data: Buffer.from(PNG, 'base64'), mime: 'image/png', name: 'one.png', width: 1, height: 1 },
    { data: Buffer.from(PNG, 'base64'), mime: 'image/png', name: 'two.png', width: 2, height: 2 },
  ])
  assert.equal(temp.length, 2)
  assert.equal(temp[0]!.name, 'two.png', 'newest temp upload comes first')
  const fileName = decodeURIComponent(temp[0]!.url.split('/').pop()!)
  const stored = await readTempUpload(fileName)
  assert.ok(stored !== undefined && stored.data.length > 0 && stored.mime === 'image/png')
  temp = await removeTempUploads([temp[0]!.id])
  assert.deepEqual(temp.map(item => item.name), ['one.png'])
  assert.equal((await removeTempUploads([temp[0]!.id])).length, 0)
  assert.equal((await listTempUploads()).length, 0)

  console.log('stores.test.ts: all store regression tests passed')
} finally {
  await fs.rm(root, { recursive: true, force: true }).catch(() => {})
}
