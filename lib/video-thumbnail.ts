// Posters are captured in the browser at upload time: the site is a static export on
// GitHub Pages, so there is no server to transcode on. Every failure path returns null
// — a missing poster is cosmetic and must never block the upload it came from.

const POSTER_MAX_EDGE = 1280
const POSTER_QUALITY = 0.82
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

export async function captureVideoPoster(file: File): Promise<Blob | null> {
  if (typeof document === 'undefined' || !file.type.startsWith('video/')) return null

  const objectUrl = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'

  try {
    video.src = objectUrl
    await waitForEvent(video, 'loadedmetadata')

    const { videoWidth: width, videoHeight: height, duration } = video
    if (!width || !height) return null

    // One second in, or the midpoint of anything shorter: the very first frame of a
    // clip is often black or a fade-in.
    video.currentTime = Number.isFinite(duration) && duration > 0 ? Math.min(1, duration / 2) : 0
    await waitForEvent(video, 'seeked')

    const scale = Math.min(1, POSTER_MAX_EDGE / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)

    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(video, 0, 0, canvas.width, canvas.height)

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', POSTER_QUALITY)
    })
  } catch {
    return null
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(objectUrl)
  }
}
