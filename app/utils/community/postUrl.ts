// Canonical public URL for a post permalink (/p/<id>), sharing the same origin
// resolution as profile links: `publicProfileOrigin` pins share links to the
// canonical domain, empty config falls back to the current origin (path-only on
// the server so SSR links stay origin-relative).

import { publicShareOrigin } from '~/utils/profile/publicUrl'

export function publicPostPath(postId: string): string {
  return `/p/${postId}`
}

export function publicPostUrl(postId: string): string {
  const origin = publicShareOrigin() || (import.meta.client ? window.location.origin : '')
  return `${origin}${publicPostPath(postId)}`
}
