// The hosted picture of one version of a widget (~/widgets/versionThumbs), as a URL — or
// null when the commit has no author to own one. The URL is derived, not looked up: a 404 just
// means nobody rendered that version, so callers show it with an onerror fallback.

import { VERSION_THUMB_BUCKET, versionThumbPath } from '~/widgets/versionThumbs'

export function useVersionThumbUrl() {
  let client: ReturnType<typeof useSupabaseClient> | null = null
  try {
    client = useSupabaseClient()
  } catch {
    client = null
  }
  return (authorId: string | undefined | null, commitId: string | undefined | null): string | null => {
    const path = versionThumbPath(authorId, commitId)
    if (!path || !client) return null
    try {
      return client.storage.from(VERSION_THUMB_BUCKET).getPublicUrl(path).data.publicUrl
    } catch {
      return null
    }
  }
}
