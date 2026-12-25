// A one-off pass over event media that was uploaded before the site re-encoded
// anything. Events only: the hero background is left exactly as it is.
// It runs in the admin's browser, the same place new uploads are processed, so there
// is exactly one implementation of "what a web-sized file looks like" on this site.
//
// Two rules keep it safe to run twice: a file is replaced only when the new version is
// genuinely smaller, and the old object is deleted only after the row that pointed at
// it has been saved.

import {
  THUMBNAIL_MAX_EDGE,
  THUMBNAIL_QUALITY,
  POSTER_MAX_EDGE,
  POSTER_QUALITY,
  WEB_IMAGE_MAX_EDGE,
  WEB_IMAGE_QUALITY,
  encodeCanvas,
  renderImageVariant,
  scaleToCanvas,
  type EncodedImage,
} from '@/lib/image-resize'
import { captureVideoFrameFromUrl } from '@/lib/video-thumbnail'
import {
  fetchAdminEvents,
  savePortfolioEvent,
  storagePathFromPublicUrl,
  uploadOptimizedBlob,
} from '@/lib/site-content-api'
import type { EventGalleryMedia, PortfolioEvent } from '@/lib/site-content'

export type OptimizeProgress = { done: number; total: number; label: string }

export type OptimizeReport = {
  rewritten: number
  thumbnails: number
  skipped: number
  failed: number
  bytesBefore: number
  bytesAfter: number
  notes: string[]
}

type Area = 'hero' | 'events'

function areaOf(url: string): Area {
  return storagePathFromPublicUrl(url)?.startsWith('hero/') ? 'hero' : 'events'
}

function isOurs(url: string | null | undefined): url is string {
  return Boolean(storagePathFromPublicUrl(url))
}

async function fetchStoredFile(url: string): Promise<{ blob: Blob; file: File } | null> {
  try {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) return null

    const blob = await response.blob()
    const name = storagePathFromPublicUrl(url)?.split('/').pop() ?? 'media'
    return { blob, file: new File([blob], name, { type: blob.type }) }
  } catch {
    return null
  }
}

async function uploadVariant(variant: EncodedImage, area: Area) {
  return uploadOptimizedBlob(variant.blob, area, variant.extension, variant.contentType)
}

async function encodeFromCanvas(canvas: HTMLCanvasElement, maxEdge: number, quality: number) {
  const scaled = scaleToCanvas(canvas, canvas.width, canvas.height, maxEdge)
  return scaled ? encodeCanvas(scaled, quality) : null
}

type ImageOutcome =
  | { status: 'replaced'; url: string; before: number; after: number }
  | { status: 'skipped' }
  | { status: 'failed' }

// Returns the new URL only when the re-encode is a real improvement; the caller is
// responsible for saving it and then deleting what it replaced.
async function optimizeStoredImage(url: string): Promise<ImageOutcome> {
  if (!isOurs(url)) return { status: 'skipped' }

  const fetched = await fetchStoredFile(url)
  if (!fetched) return { status: 'failed' }

  const { blob, file } = fetched
  if (!blob.type.startsWith('image/') || blob.type === 'image/gif') return { status: 'skipped' }

  const variant = await renderImageVariant(file, WEB_IMAGE_MAX_EDGE, WEB_IMAGE_QUALITY)
  if (!variant || variant.blob.size >= blob.size) return { status: 'skipped' }

  const uploaded = await uploadVariant(variant, areaOf(url))
  if (!uploaded) return { status: 'failed' }

  return { status: 'replaced', url: uploaded, before: blob.size, after: variant.blob.size }
}

async function buildImageThumbnail(url: string): Promise<string | null> {
  const fetched = await fetchStoredFile(url)
  if (!fetched || !fetched.blob.type.startsWith('image/')) return null

  const thumb = await renderImageVariant(fetched.file, THUMBNAIL_MAX_EDGE, THUMBNAIL_QUALITY)
  return thumb ? uploadVariant(thumb, areaOf(url)) : null
}

async function buildVideoArtwork(url: string, area: Area) {
  const frame = await captureVideoFrameFromUrl(url)
  if (!frame) return { poster_url: null, thumb_url: null }

  const [poster, thumb] = await Promise.all([
    encodeFromCanvas(frame, POSTER_MAX_EDGE, POSTER_QUALITY),
    encodeFromCanvas(frame, THUMBNAIL_MAX_EDGE, THUMBNAIL_QUALITY),
  ])
  const [poster_url, thumb_url] = await Promise.all([
    poster ? uploadVariant(poster, area) : null,
    thumb ? uploadVariant(thumb, area) : null,
  ])
  return { poster_url, thumb_url }
}

export async function optimizeExistingMedia(onProgress?: (progress: OptimizeProgress) => void): Promise<OptimizeReport> {
  const report: OptimizeReport = {
    rewritten: 0,
    thumbnails: 0,
    skipped: 0,
    failed: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    notes: [],
  }

  const events = await fetchAdminEvents()

  // One unit of work per piece of media, counted up front so the progress bar means
  // something.
  const total = events.reduce((count, event) => count
    + (isOurs(event.media_url) && event.media_type === 'image' ? 1 : 0)
    + (event.gallery_media?.length ?? 0), 0)
  let done = 0

  const step = (label: string) => {
    done += 1
    onProgress?.({ done, total, label })
  }

  for (const event of events) {
    const label = event.title.en || event.title.es || `Event ${event.display_number}`
    let draft: PortfolioEvent = event
    let touched = false

    if (isOurs(event.media_url) && event.media_type === 'image') {
      const outcome = await optimizeStoredImage(event.media_url)
      if (outcome.status === 'replaced') {
        draft = { ...draft, media_url: outcome.url }
        touched = true
        report.rewritten += 1
        report.bytesBefore += outcome.before
        report.bytesAfter += outcome.after
      } else if (outcome.status === 'failed') {
        report.failed += 1
      } else {
        report.skipped += 1
      }
      step(`${label} · cover`)
    }

    const gallery: EventGalleryMedia[] = []
    for (const item of draft.gallery_media ?? []) {
      let next = item

      if (item.type === 'image' && isOurs(item.url)) {
        const outcome = await optimizeStoredImage(item.url)
        if (outcome.status === 'replaced') {
          next = { ...next, url: outcome.url }
          touched = true
          report.rewritten += 1
          report.bytesBefore += outcome.before
          report.bytesAfter += outcome.after
        } else if (outcome.status === 'failed') {
          report.failed += 1
        } else {
          report.skipped += 1
        }

        if (!next.thumb_url) {
          const thumb = await buildImageThumbnail(next.url)
          if (thumb) {
            next = { ...next, thumb_url: thumb }
            touched = true
            report.thumbnails += 1
          }
        }
      } else if (item.type === 'video' && isOurs(item.url) && (!item.thumb_url || !item.poster_url)) {
        const artwork = await buildVideoArtwork(item.url, areaOf(item.url))
        if (artwork.thumb_url || artwork.poster_url) {
          next = {
            ...next,
            poster_url: next.poster_url ?? artwork.poster_url,
            thumb_url: next.thumb_url ?? artwork.thumb_url,
          }
          touched = true
          report.thumbnails += 1
        } else {
          report.failed += 1
          report.notes.push(`No frame could be read from a video in "${label}".`)
        }
      } else {
        report.skipped += 1
      }

      gallery.push(next)
      step(`${label} · gallery`)
    }

    // savePortfolioEvent diffs against the stored row and deletes whatever this save
    // dropped, so the files these URLs replaced are cleaned up by the save itself.
    if (touched) await savePortfolioEvent({ ...draft, gallery_media: gallery })
  }

  return report
}
