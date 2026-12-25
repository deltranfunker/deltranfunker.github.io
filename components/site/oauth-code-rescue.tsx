'use client'

import { useEffect } from 'react'

// When the requested redirect URL is not on the Supabase allowlist, GoTrue silently
// falls back to the project's Site URL, so the OAuth ?code= lands on the public home
// page instead of /auth/callback/ and nobody exchanges it. Hand it over to the
// callback route, which is the only place that knows how to finish the sign-in.
export default function OAuthCodeRescue() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (!params.get('code')) return

    const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
    window.location.replace(`${basePath}/auth/callback/${window.location.search}`)
  }, [])

  return null
}
