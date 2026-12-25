// Every visual that enters the site is re-encoded in the browser before it is uploaded:
// the site is a static export on GitHub Pages and the Supabase image transformer is a
// paid add-on, so there is nowhere else to resize. WebP with a JPEG fallback, and the
// derivative is kept only when it actually beats the original.

export const WEB_IMAGE_MAX_EDGE = 1920
export const WEB_IMAGE_QUALITY = 0.82
export const POSTER_MAX_EDGE = 1280
export const POSTER_QUALITY = 0.8
export const THUMBNAIL_MAX_EDGE = 400
export const THUMBNAIL_QUALITY = 0.7

export type EncodedImage = { blob: Blob; extension: string; contentType: string }

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality))
}

export async function encodeCanvas(canvas: HTMLCanvasElement, quality: number): Promise<EncodedImage | null> {
  // An unsupported type makes toBlob silently hand back a PNG, so check what came out.
  const webp = await toBlob(canvas, 'image/webp', quality)
  if (webp?.type === 'image/webp') return { blob: webp, extension: 'webp', contentType: 'image/webp' }

  const jpeg = await toBlob(canvas, 'image/jpeg', quality)
  return jpeg ? { blob: jpeg, extension: 'jpg', contentType: 'image/jpeg' } : null
}

export function scaleToCanvas(source: CanvasImageSource, width: number, height: number, maxEdge: number) {
  if (!width || !height) return null

  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))

  const context = canvas.getContext('2d')
  if (!context) return null
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

async function decodeImageFile(file: File): Promise<ImageBitmap | HTMLImageElement | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file)
    } catch {
      // Fall through to the <img> path below.
    }
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('The image could not be decoded.'))
      image.src = objectUrl
    })
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function sourceSize(source: ImageBitmap | HTMLImageElement) {
  return source instanceof HTMLImageElement
    ? { width: source.naturalWidth, height: source.naturalHeight }
    : { width: source.width, height: source.height }
}

export async function renderImageVariant(file: File, maxEdge: number, quality: number): Promise<EncodedImage | null> {
  if (typeof document === 'undefined' || !file.type.startsWith('image/')) return null
  // A canvas keeps one frame, which would quietly kill an animated GIF.
  if (file.type === 'image/gif') return null

  const source = await decodeImageFile(file)
  if (!source) return null

  try {
    const { width, height } = sourceSize(source)
    const canvas = scaleToCanvas(source, width, height, maxEdge)
    return canvas ? await encodeCanvas(canvas, quality) : null
  } catch {
    return null
  } finally {
    if (!(source instanceof HTMLImageElement)) source.close()
  }
}
