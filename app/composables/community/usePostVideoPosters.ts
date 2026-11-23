// Making and repairing the poster (first-frame still) of a post's videos.
//
//  - attachPosters(): the uploader, right after the media rows are written. The frame
//    is read from the picked File itself — no network, no CORS — then uploaded next to
//    the video and recorded on the row. Best effort and bounded: a video the browser
//    cannot decode keeps no poster, and the post is published either way.
//  - repairPosters(): an older video of the VIEWER'S OWN post with no poster yet. The
//    frame is read from the public URL (the bucket answers CORS with `*`). Once per row
//    per tab, one at a time, fire-and-forget — the same contract as the widget
//    thumbnail backfill (useThumbnailBackfill). Other authors' videos are left to
//    scripts/backfill-video-posters.ts: a poster is content under someone's byline, and
//    the owner-only UPDATE policy (0012) would refuse the write anyway.
//
// Both write `poster_url` with a separate UPDATE after the row exists, never in the
// INSERT: on a database that predates the column the insert would fail and take the
// post down with it, while a failed update only costs the poster.
import type { Database } from '~/types/database.types'
import type { ProfileFeedMedia } from '~/types/profileFeed'
import { captureVideoStill, needsPoster, posterStoragePath } from '~/utils/community/postVideoPoster'

const BUCKET = 'profile-posts'

/** How long a publish waits on its posters before going on without them. They keep
 *  going in the background either way; this only bounds the composer's spinner. */
export const POSTER_PUBLISH_WAIT_MS = 4000

/** Resolve when `work` does, or after POSTER_PUBLISH_WAIT_MS — whichever is first. */
export function withinPosterWait(work: Promise<unknown>, ms = POSTER_PUBLISH_WAIT_MS): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    work.catch(() => {}).finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Rows this tab already tried to repair — success or failure, once. */
const _repairAttempted = new Set<string>()
let _repairQueue: Promise<unknown> = Promise.resolve()

interface PosterTarget {
  id: string
  storage_path: string
  media_type: string
}

export function usePostVideoPosters(): {
  attachPosters: (rows: PosterTarget[], sources: Map<string, Blob>) => Promise<number>
  repairPosters: (media: ProfileFeedMedia[], ownerId: string | null | undefined, viewerId: string | null | undefined) => void
} {
  const supabase = useSupabaseClient<Database>()

  async function store(row: PosterTarget, still: Blob): Promise<boolean> {
    const path = posterStoragePath(row.storage_path)
    const { error: upErr } = await supabase.storage
      .from(BUCKET)
      .upload(path, still, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: true })
    if (upErr) return false
    const { data } = supabase.storage.from(BUCKET).getPublicUrl(path)
    const { error } = await supabase
      .from('profile_post_media')
      .update({ poster_url: data.publicUrl })
      .eq('id', row.id)
    return !error
  }

  /** Posters for freshly uploaded videos, keyed by storage path → the picked file. */
  async function attachPosters(rows: PosterTarget[], sources: Map<string, Blob>): Promise<number> {
    if (!import.meta.client) return 0
    const videos = rows.filter((row) => row.media_type === 'video' && sources.has(row.storage_path))
    const results = await Promise.all(videos.map(async (row) => {
      try {
        const still = await captureVideoStill(sources.get(row.storage_path)!, { timeoutMs: 8000 })
        return still ? await store(row, still) : false
      } catch {
        return false
      }
    }))
    return results.filter(Boolean).length
  }

  function repairPosters(media: ProfileFeedMedia[], ownerId: string | null | undefined, viewerId: string | null | undefined): void {
    if (!import.meta.client || !viewerId || ownerId !== viewerId) return
    for (const item of media) {
      if (!needsPoster(item) || _repairAttempted.has(item.id) || !item.storage_path) continue
      _repairAttempted.add(item.id)
      _repairQueue = _repairQueue.catch(() => {}).then(async () => {
        try {
          const still = await captureVideoStill(item.url, { timeoutMs: 12_000 })
          if (still) await store(item, still)
        } catch {
          // Best effort by design — see the header.
        }
      })
    }
  }

  return { attachPosters, repairPosters }
}

/** Test hook. */
export function __resetPostVideoPosters(): void {
  _repairAttempted.clear()
  _repairQueue = Promise.resolve()
}
