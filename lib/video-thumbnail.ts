// A video frame grabbed in the browser at upload time, so the gallery never has to
// download a video just to show what it looks like. Every failure path returns null:
// a missing poster is cosmetic and must not take the upload down with it.

import { scaleToCanvas } from '@/lib/image-resize'

const CAPTURE_MAX_EDGE = 1920
const STEP_TIMEOUT_MS = 10000

function waitForEvent(video: HTMLVideoElement, eventName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for ${eventName}.`))
    }, STEP_TIMEOUT_MS)

    function cleanup() {
      window.clearTimeout(timer)
      video.removeEventListener(eventName, onDone)
      video.removeEventListener('error', onError)
    }
    function onDone() {
      cleanup()
      resolve()
    }
    function onError() {
      cleanup()
      reject(new Error('The video could not be decoded.'))
    }

    video.addEventListener(eventName, onDone, { once: true })
    video.addEventListener('error', onError, { once: true })
  })
}

// Returns a full-size canvas; the caller scales it down to each size it needs, so the
// video is only decoded once however many derivatives come out of it.
export async function captureVideoFrame(file: File): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined' || !file.type.startsWith('video/')) return null

  const objectUrl = URL.createObjectURL(file)
  try {
    return await captureFromSource(objectUrl, false)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

// Same capture against a video already in storage. The browser range-requests only the
// part it needs to render the frame, so this never downloads the whole file, and
// crossOrigin keeps the canvas untainted so it can still be read back.
export async function captureVideoFrameFromUrl(url: string): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined') return null
  return captureFromSource(url, true)
}

async function captureFromSource(src: string, crossOrigin: boolean): Promise<HTMLCanvasElement | null> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  if (crossOrigin) video.crossOrigin = 'anonymous'

  try {
    video.src = src
    await waitForEvent(video, 'loadedmetadata')

    const { videoWidth: width, videoHeight: height, duration } = video
    if (!width || !height) return null

    // One second in, or the midpoint of anything shorter: the opening frame of a clip
    // is usually black or a fade-in.
    video.currentTime = Number.isFinite(duration) && duration > 0 ? Math.min(1, duration / 2) : 0
    await waitForEvent(video, 'seeked')

    return scaleToCanvas(video, width, height, CAPTURE_MAX_EDGE)
  } catch {
    return null
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}
