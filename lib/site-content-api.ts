import {
  DEFAULT_EVENTS,
  DEFAULT_SITE_SETTINGS,
  DEFAULT_PUBLIC_CONTENT,
  type PortfolioEvent,
  type PortfolioEventSummary,
  type PublicSiteContent,
  type SiteSettings,
} from '@/lib/site-content'
import { getSupabaseBrowserClient } from '@/lib/supabase/client'
import { captureVideoFrame } from '@/lib/video-thumbnail'
import {
  POSTER_MAX_EDGE,
  POSTER_QUALITY,
  THUMBNAIL_MAX_EDGE,
  THUMBNAIL_QUALITY,
  WEB_IMAGE_MAX_EDGE,
  WEB_IMAGE_QUALITY,
  encodeCanvas,
  renderImageVariant,
  scaleToCanvas,
} from '@/lib/image-resize'

export type AdminAccess =
  | { status: 'setup-needed' }
  | { status: 'signed-out' }
  | { status: 'forbidden' }
  | { status: 'admin'; account: string }

const SETTINGS_COLUMNS = 'id,hero_media_url,hero_media_type,hero_scanlines_enabled,about_copy,contact_email,contact_instagram,contact_phone,show_contact_email,show_contact_instagram,show_contact_phone,updated_at'
const EVENT_SUMMARY_COLUMNS = 'id,display_number,sort_order,title,description,media_url,media_type,visual_style,link_url,is_active,created_at,updated_at'
const EVENT_COLUMNS = `${EVENT_SUMMARY_COLUMNS},detail_description,gallery_media`

export async function getPublicSiteContent(): Promise<PublicSiteContent> {
  const client = getSupabaseBrowserClient()
  if (!client) return DEFAULT_PUBLIC_CONTENT

  const [settingsResult, eventsResult] = await Promise.all([
    client.from('site_settings_public').select(SETTINGS_COLUMNS).eq('id', 'primary').maybeSingle(),
    client.from('events').select(EVENT_SUMMARY_COLUMNS).eq('is_active', true).order('sort_order', { ascending: true }),
  ])

  if (settingsResult.error || eventsResult.error) {
    throw new Error('Public site content could not be loaded.')
  }

  return {
    settings: (settingsResult.data as SiteSettings | null) ?? DEFAULT_SITE_SETTINGS,
    events: (eventsResult.data as PortfolioEventSummary[] | null) ?? DEFAULT_EVENTS,
  }
}

export async function fetchPublicEvent(reference: { id?: string; displayNumber?: string }): Promise<PortfolioEvent | null> {
  const client = getSupabaseBrowserClient()
  const fallback = reference.displayNumber
    ? DEFAULT_EVENTS.find((event) => event.display_number === reference.displayNumber) ?? null
    : null
  if (!client) return fallback
  if (!reference.id && !reference.displayNumber) return null

  let query = client.from('events').select(EVENT_COLUMNS).eq('is_active', true)
  query = reference.id ? query.eq('id', reference.id) : query.eq('display_number', reference.displayNumber!)
  const { data, error } = await query.maybeSingle()
  if (error) throw new Error('This event could not be loaded.')
  return (data as PortfolioEvent | null) ?? null
}

type SupabaseBrowserClient = NonNullable<ReturnType<typeof getSupabaseBrowserClient>>

// Safety net: the OAuth callback is supposed to land on /auth/callback/, but if the
// Supabase redirect allowlist rejects that URL, GoTrue silently falls back to the
// project's Site URL and the ?code= ends up on whatever page that points at. Exchange
// it here too so the sign-in still completes, then strip it from the address bar so a
// revalidation never replays an already-used code.
async function consumeOAuthCodeInUrl(client: SupabaseBrowserClient) {
  if (typeof window === 'undefined') return

  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  if (!code) return

  try {
    await client.auth.exchangeCodeForSession(code)
  } catch {
    // Ignored on purpose: the access check below reports the signed-out state.
  }

  params.delete('code')
  const query = params.toString()
  window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`)
}

export async function getAdminAccess(): Promise<AdminAccess> {
  const client = getSupabaseBrowserClient()
  if (!client) return { status: 'setup-needed' }

  await consumeOAuthCodeInUrl(client)

  const { data: sessionData, error: sessionError } = await client.auth.getSession()
  if (sessionError) throw new Error('Could not check the admin session.')
  if (!sessionData.session) return { status: 'signed-out' }

  const { data: userData, error: userError } = await client.auth.getUser()
  if (userError || !userData.user) {
    await client.auth.signOut()
    return { status: 'signed-out' }
  }

  const { data: isAdmin, error: authorizationError } = await client.rpc('is_site_admin')
  if (authorizationError) throw new Error('Could not verify the GitHub account allowlist.')
  if (isAdmin !== true) {
    await client.auth.signOut()
    return { status: 'forbidden' }
  }

  return { status: 'admin', account: userData.user.email ?? '@deltranfunker' }
}

export async function signInWithGitHub() {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured for this build.')

  const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
  const redirectTo = process.env.NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL
    || `${window.location.origin}${basePath}/auth/callback/`
  const { error } = await client.auth.signInWithOAuth({
    provider: 'github',
    options: { redirectTo, scopes: 'read:user user:email' },
  })

  if (error) throw new Error('GitHub sign-in is unavailable. Confirm that the GitHub provider is enabled.')
}

export async function signOutAdmin() {
  const client = getSupabaseBrowserClient()
  if (!client) return
  const { error } = await client.auth.signOut()
  if (error) throw new Error('Could not sign out.')
}

export async function fetchAdminSettings(): Promise<SiteSettings> {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured.')

  const { data, error } = await client.from('site_settings').select(SETTINGS_COLUMNS).eq('id', 'primary').maybeSingle()
  if (error) throw new Error('Could not load site settings.')
  return (data as SiteSettings | null) ?? DEFAULT_SITE_SETTINGS
}

export async function fetchAdminEvents(): Promise<PortfolioEvent[]> {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured.')

  const { data, error } = await client.from('events').select(EVENT_COLUMNS).order('sort_order', { ascending: true })
  if (error) throw new Error('Could not load events.')
  return (data as PortfolioEvent[] | null) ?? []
}

export async function saveSiteSettings(settings: SiteSettings): Promise<SiteSettings> {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured.')

  const { data, error } = await client.from('site_settings')
    .update({ ...settings, updated_at: new Date().toISOString() })
    .eq('id', 'primary')
    .select(SETTINGS_COLUMNS)
    .single()
  if (error || !data) throw new Error('Could not save site settings.')
  return data as SiteSettings
}

const MEDIA_BUCKET = 'site-media'

type StoredEventMedia = Pick<PortfolioEvent, 'id' | 'media_url' | 'gallery_media'>

function collectEventMediaUrls(event: Pick<PortfolioEvent, 'media_url' | 'gallery_media'>): string[] {
  const urls: string[] = []
  if (event.media_url) urls.push(event.media_url)
  for (const item of event.gallery_media ?? []) {
    // An embed lives on YouTube or Vimeo; only its generated poster is ours.
    if (item.type !== 'embed') urls.push(item.url)
    if (item.poster_url) urls.push(item.poster_url)
    if (item.thumb_url) urls.push(item.thumb_url)
  }
  return urls
}

// The row stores a public URL, so map it back to the object path the storage API wants.
// Anything that is not an object of our own bucket yields null and is never deleted.
export function storagePathFromPublicUrl(value: string | null | undefined): string | null {
  if (!value) return null

  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }

  const marker = `/storage/v1/object/public/${MEDIA_BUCKET}/`
  const index = url.pathname.indexOf(marker)
  if (index === -1) return null

  const path = decodeURIComponent(url.pathname.slice(index + marker.length))
  return path || null
}

async function collectReferencedPaths(client: SupabaseBrowserClient, ignoreEventId?: string) {
  const referenced = new Set<string>()

  const [eventsResult, settingsResult] = await Promise.all([
    client.from('events').select('id,media_url,gallery_media'),
    client.from('site_settings').select('hero_media_url').eq('id', 'primary').maybeSingle(),
  ])
  if (eventsResult.error || settingsResult.error) return null

  for (const row of (eventsResult.data ?? []) as StoredEventMedia[]) {
    if (ignoreEventId && row.id === ignoreEventId) continue
    for (const url of collectEventMediaUrls(row)) {
      const path = storagePathFromPublicUrl(url)
      if (path) referenced.add(path)
    }
  }

  const heroPath = storagePathFromPublicUrl((settingsResult.data as { hero_media_url: string | null } | null)?.hero_media_url)
  if (heroPath) referenced.add(heroPath)

  return referenced
}

// Deleting from storage is permanent, so drop a file only once nothing else points at
// it. A cleanup that fails is never surfaced: the row change it follows already stuck,
// and reporting it as a failed save would be a lie.
async function deleteUnusedMedia(client: SupabaseBrowserClient, urls: string[], ignoreEventId?: string) {
  const paths = [...new Set(urls.map(storagePathFromPublicUrl).filter((path): path is string => Boolean(path)))]
  if (!paths.length) return

  try {
    const referenced = await collectReferencedPaths(client, ignoreEventId)
    if (!referenced) return

    const removable = paths.filter((path) => !referenced.has(path))
    if (!removable.length) return

    await client.storage.from(MEDIA_BUCKET).remove(removable)
  } catch {
    // Leaving a file behind is recoverable; interrupting the caller is not.
  }
}

export async function savePortfolioEvent(event: PortfolioEvent): Promise<PortfolioEvent> {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured.')

  // Read the stored media before overwriting it, so whatever this save drops can be
  // deleted from storage afterwards.
  const previous = event.id
    ? ((await client.from('events').select('id,media_url,gallery_media').eq('id', event.id).maybeSingle()).data as StoredEventMedia | null)
    : null

  const payload = {
    display_number: event.display_number.trim(),
    sort_order: Number(event.sort_order),
    title: event.title,
    description: event.description,
    detail_description: event.detail_description,
    gallery_media: event.gallery_media,
    media_url: event.media_url,
    media_type: event.media_type,
    visual_style: event.visual_style,
    link_url: event.link_url,
    is_active: event.is_active,
    updated_at: new Date().toISOString(),
  }

  const result = event.id
    ? await client.from('events').update(payload).eq('id', event.id).select(EVENT_COLUMNS).single()
    : await client.from('events').insert(payload).select(EVENT_COLUMNS).single()

  if (result.error || !result.data) throw new Error('Could not save this event. Check that its number is unique.')

  const saved = result.data as PortfolioEvent
  if (previous) {
    const keptPaths = new Set(
      collectEventMediaUrls(saved).map(storagePathFromPublicUrl).filter((path): path is string => Boolean(path)),
    )
    const dropped = collectEventMediaUrls(previous).filter((url) => {
      const path = storagePathFromPublicUrl(url)
      return path ? !keptPaths.has(path) : false
    })
    await deleteUnusedMedia(client, dropped, saved.id)
  }

  return saved
}

export async function deletePortfolioEvent(id: string) {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured.')

  const { data: existing } = await client.from('events').select('id,media_url,gallery_media').eq('id', id).maybeSingle()

  const { error } = await client.from('events').delete().eq('id', id)
  if (error) throw new Error('Could not delete this event.')

  if (existing) await deleteUnusedMedia(client, collectEventMediaUrls(existing as StoredEventMedia), id)
}

export async function uploadContentMedia(file: File, area: 'hero' | 'events') {
  const client = getSupabaseBrowserClient()
  if (!client) throw new Error('Supabase is not configured.')
  if (file.size > 50 * 1024 * 1024) throw new Error('Choose a file smaller than 50 MB.')

  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'video/mp4', 'video/webm'])
  if (!allowedTypes.has(file.type)) throw new Error('Use a JPG, PNG, WebP, GIF, AVIF, MP4, or WebM file.')

  const extension = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'media'

  // Event stills are re-encoded for the web here so nobody has to remember to export
  // them that way, and fall back to the file as picked whenever that would not
  // actually be lighter. The hero background is uploaded exactly as chosen.
  const webVariant = area === 'events' && !file.type.startsWith('video/')
    ? await renderImageVariant(file, WEB_IMAGE_MAX_EDGE, WEB_IMAGE_QUALITY)
    : null
  const source = webVariant && webVariant.blob.size < file.size
    ? webVariant
    : { blob: file as Blob, extension, contentType: file.type }

  const url = await uploadMediaBlob(client, source.blob, area, source.extension, source.contentType)
  if (!url) throw new Error('Media upload failed. Confirm that your GitHub account is authorized.')

  return {
    url,
    type: file.type.startsWith('video/') ? 'video' as const : 'image' as const,
  }
}

async function uploadMediaBlob(
  client: SupabaseBrowserClient,
  blob: Blob,
  area: 'hero' | 'events',
  extension: string,
  contentType: string,
) {
  const path = `${area}/${crypto.randomUUID()}.${extension}`
  const { data, error } = await client.storage.from(MEDIA_BUCKET).upload(path, blob, {
    cacheControl: '31536000',
    contentType,
    upsert: false,
  })
  if (error || !data) return null

  return client.storage.from(MEDIA_BUCKET).getPublicUrl(data.path).data.publicUrl
}

// For the re-optimization pass, which builds its blobs from media already in storage
// rather than from a file the admin just picked.
export async function uploadOptimizedBlob(
  blob: Blob,
  area: 'hero' | 'events',
  extension: string,
  contentType: string,
): Promise<string | null> {
  const client = getSupabaseBrowserClient()
  if (!client) return null
  return uploadMediaBlob(client, blob, area, extension, contentType)
}

async function encodeFromCanvas(canvas: HTMLCanvasElement, maxEdge: number, quality: number) {
  const scaled = scaleToCanvas(canvas, canvas.width, canvas.height, maxEdge)
  return scaled ? encodeCanvas(scaled, quality) : null
}

// The small artwork the gallery strip shows, plus a cover for the video player. Both
// are optional by design: a missing derivative degrades to a heavier preview, while
// throwing here would lose an upload that already succeeded.
export async function uploadMediaDerivatives(
  file: File,
  area: 'hero' | 'events',
): Promise<{ thumb_url: string | null; poster_url: string | null }> {
  const nothing = { thumb_url: null, poster_url: null }
  const client = getSupabaseBrowserClient()
  if (!client) return nothing

  try {
    if (file.type.startsWith('video/')) {
      // Decode the video once and cut both sizes from the same frame.
      const frame = await captureVideoFrame(file)
      if (!frame) return nothing

      const [poster, thumb] = await Promise.all([
        encodeFromCanvas(frame, POSTER_MAX_EDGE, POSTER_QUALITY),
        encodeFromCanvas(frame, THUMBNAIL_MAX_EDGE, THUMBNAIL_QUALITY),
      ])
      const [poster_url, thumb_url] = await Promise.all([
        poster ? uploadMediaBlob(client, poster.blob, area, poster.extension, poster.contentType) : null,
        thumb ? uploadMediaBlob(client, thumb.blob, area, thumb.extension, thumb.contentType) : null,
      ])
      return { poster_url, thumb_url }
    }

    const thumb = await renderImageVariant(file, THUMBNAIL_MAX_EDGE, THUMBNAIL_QUALITY)
    if (!thumb) return nothing

    return {
      poster_url: null,
      thumb_url: await uploadMediaBlob(client, thumb.blob, area, thumb.extension, thumb.contentType),
    }
  } catch {
    return nothing
  }
}
