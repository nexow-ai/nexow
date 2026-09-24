// A signed URL for one private message attachment (see utils/community/dmMedia).
// Signed once per path and shared across bubbles, re-signed a few minutes
// before it expires; a failure (no access, file gone) leaves `url` null so the
// bubble shows a placeholder instead of a broken image.

import { ref, watch, type Ref } from 'vue'
import type { Database } from '~/types/database.types'
import { DM_MEDIA_BUCKET, DM_MEDIA_URL_TTL_SECONDS } from '~/utils/community/dmMedia'

interface Signed { url: string, expiresAt: number }

const cache = new Map<string, Signed>()
const pending = new Map<string, Promise<string | null>>()

/** Test seam: forget every signed URL. */
export function resetDmMediaUrlCache(): void {
  cache.clear()
  pending.clear()
}

export function useDmMediaUrl(path: Ref<string>) {
  const supabase = useSupabaseClient<Database>()
  const url = ref<string | null>(null)
  const failed = ref(false)

  async function sign(p: string): Promise<string | null> {
    const hit = cache.get(p)
    // Five minutes of margin: a video may be paused and resumed later.
    if (hit && hit.expiresAt - Date.now() > 5 * 60 * 1000) return hit.url
    const inflight = pending.get(p)
    if (inflight) return inflight
    const request = (async () => {
      const { data, error } = await supabase.storage
        .from(DM_MEDIA_BUCKET)
        .createSignedUrl(p, DM_MEDIA_URL_TTL_SECONDS)
      if (error || !data?.signedUrl) return null
      cache.set(p, { url: data.signedUrl, expiresAt: Date.now() + DM_MEDIA_URL_TTL_SECONDS * 1000 })
      return data.signedUrl
    })().finally(() => pending.delete(p))
    pending.set(p, request)
    return request
  }

  watch(path, async (p) => {
    failed.value = false
    url.value = cache.get(p)?.url ?? null
    const signed = await sign(p)
    if (p !== path.value) return
    url.value = signed
    failed.value = signed === null
  }, { immediate: true })

  return { url, failed }
}
