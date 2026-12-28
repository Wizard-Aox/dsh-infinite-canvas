/**
 * Browser-side preparation for images dropped from the OS file manager into
 * the layer workbench. Files stay local until the caller uploads the returned
 * data URL as an immutable canvas asset; the original files are never edited.
 */

export const LOCAL_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export type LocalImageMime = (typeof LOCAL_IMAGE_MIME_TYPES)[number]

const EXTENSION_MIME: Readonly<Record<string, LocalImageMime>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

/**
 * Standard MIME first, then a conservative extension fallback for operating
 * systems that hand browsers an empty or generic type. SVG/PSD/BMP and other
 * formats are deliberately unsupported by canvas assets.
 */
export function supportedLocalImageMime(file: Pick<File, 'name' | 'type'>): LocalImageMime | undefined {
  const declared = file.type.toLowerCase().split(';')[0]?.trim() ?? ''
  if ((LOCAL_IMAGE_MIME_TYPES as readonly string[]).includes(declared)) return declared as LocalImageMime
  if (declared !== '' && declared !== 'application/octet-stream' && declared !== 'image/jpg' && declared !== 'image/pjpeg') return undefined
  const extension = /\.([^.]+)$/.exec(file.name.trim().toLowerCase())?.[1]
  return extension === undefined ? undefined : EXTENSION_MIME[extension]
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('failed to read local image'))
    reader.readAsDataURL(file)
  })
}

function readDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const width = image.naturalWidth
      const height = image.naturalHeight
      if (width > 0 && height > 0) resolve({ width, height })
      else reject(new Error('image dimensions unavailable'))
    }
    image.onerror = () => reject(new Error('image data cannot be decoded'))
    image.src = dataUrl
  })
}

export interface PreparedLocalImage {
  name: string
  dataUrl: string
  mime: LocalImageMime
  width: number
  height: number
}

/**
 * Validate/decode one dropped file and normalise its data URL MIME so the host
 * asset endpoint receives only the four supported raster types. Reading the
 * data URL does not modify or re-encode the original file bytes.
 */
export async function readLocalImageForUpload(file: File): Promise<PreparedLocalImage> {
  const mime = supportedLocalImageMime(file)
  if (mime === undefined) throw new Error('unsupported local image type')
  const raw = await readAsDataUrl(file)
  const separator = raw.indexOf(',')
  if (!raw.startsWith('data:') || separator < 0) throw new Error('failed to read local image')
  const dataUrl = `data:${mime};base64,${raw.slice(separator + 1)}`
  const { width, height } = await readDimensions(dataUrl)
  return { name: file.name.trim().slice(0, 200), dataUrl, mime, width, height }
}
