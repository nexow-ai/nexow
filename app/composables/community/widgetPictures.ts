// The picture a widget CARD shows before (and instead of) its live sandbox.
//
// A card has to put something true on screen the instant it appears, and a live
// sandbox takes a second or more to boot. So every card resolves a picture, in this
// order, and only falls back to the generated icon cover when none exists:
//
//   1. the post's own thumbnail (captured at publish, or repaired by the author —
//      see useThumbnailBackfill), carried in the payload;
//   2. the hosted picture of the version it runs (~/widgets/versionThumbs): the
//      author's browser uploads one per commit, at a URL anyone can compute;
//   3. a picture THIS device took the first time it rendered the card live.
//
// The third is the "generate it on first render" path for every reader. Nobody but
// the author may write a picture under the author's byline (0134 explains why), so a
// reader's capture stays on the reader's device: in the Cache Storage API, keyed by
// post and version, so a new version is never shown under an old picture. It is a
// cache of something derived and disposable — losing it costs one live render — which
// is why it lives in the browser cache rather than in an account store: there is no
// user data in it to sync. Everything here is best effort and fails closed to "no
// picture": a blocked or missing Cache Storage just means the card renders live.

import type { WidgetArtifact } from '~/types/profileFeed'
import type { WidgetVersion } from '~/widgets/db'
import { versionThumbPath, VERSION_THUMB_BUCKET } from '~/widgets/versionThumbs'
import { isCommitId } from '~/widgets/commitId'

const CACHE_NAME = 'nexow-widget-pictures-v1'
/** Pictures kept per device. A JPEG capture is ~10–40 KB, so this stays a few MB. */
export const MAX_CACHED_PICTURES = 300
const KEY_PREFIX = '/__nexow/widget-picture/'

/** Object URLs of pictures already read this session, by key. */
const memory = new Map<string, string>()
/** Hosted URLs that answered 404 this session: never asked twice. */
const missingHosted = new Set<string>()
/** Keys known to have no cached picture, so a card scrolling back in skips the read. */
const knownEmpty = new Set<string>()

/**
 * The cache key of a card's picture: the post and the exact version it runs. Null
 * when there is no version to name (a locked or broken payload has nothing to show).
 */
export function widgetPictureKey(postId: string, version: Pick<WidgetVersion, 'id' | 'createdAt'> | null): string | null {
  if (!postId || !version?.id) return null
  return `${postId}:${version.id}:${version.createdAt ?? 0}`
}

/** The hosted picture of the version a card runs, or null when the version names no
 *  author/commit (posts published before commits were stamped). */
export function hostedWidgetPictureUrl(
  version: Pick<WidgetVersion, 'provenance'> | null,
  publicUrl: (bucket: string, path: string) => string | null
): string | null {
  const prov = version?.provenance as { authorId?: unknown, commitId?: unknown } | undefined
  const authorId = typeof prov?.authorId === 'string' ? prov.authorId : null
  const commitId = isCommitId(prov?.commitId) ? prov.commitId : null
  const path = versionThumbPath(authorId, commitId)
  if (!path) return null
  const url = publicUrl(VERSION_THUMB_BUCKET, path)
  return url && !missingHosted.has(url) ? url : null
}

export function markHostedPictureMissing(url: string): void {
  missingHosted.add(url)
}

/** The picture already known for a card, synchronously: the payload's, else one read
 *  earlier this session. What the first frame of a card can show. */
export function immediateWidgetPicture(artifact: WidgetArtifact, key: string | null): string | null {
  if (artifact.thumbnail) return artifact.thumbnail
  return key ? memory.get(key) ?? null : null
}

function cacheApi(): CacheStorage | null {
  try {
    return typeof caches !== 'undefined' ? caches : null
  } catch {
    return null
  }
}

function requestFor(key: string): string {
  const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost'
  return `${origin}${KEY_PREFIX}${encodeURIComponent(key)}`
}

/** This device's picture of a card, or null. */
export async function readCachedWidgetPicture(key: string): Promise<string | null> {
  const known = memory.get(key)
  if (known) return known
  if (knownEmpty.has(key)) return null
  const api = cacheApi()
  if (!api) return null
  try {
    const cache = await api.open(CACHE_NAME)
    const hit = await cache.match(requestFor(key))
    if (!hit) {
      knownEmpty.add(key)
      return null
    }
    const url = URL.createObjectURL(await hit.blob())
    memory.set(key, url)
    return url
  } catch {
    return null
  }
}

/** Keep a capture of a card for the next time it shows. Bounded: the oldest pictures
 *  go first once the cache holds MAX_CACHED_PICTURES. */
export async function storeCachedWidgetPicture(key: string, dataUrl: string): Promise<void> {
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl)) return
  const api = cacheApi()
  try {
    const blob = await (await fetch(dataUrl)).blob()
    memory.set(key, URL.createObjectURL(blob))
    knownEmpty.delete(key)
    if (!api) return
    const cache = await api.open(CACHE_NAME)
    await cache.put(requestFor(key), new Response(blob, {
      headers: { 'content-type': blob.type || 'image/jpeg' }
    }))
    const keys = await cache.keys()
    // keys() lists in insertion order, so the head is the oldest.
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_CACHED_PICTURES))) {
      await cache.delete(old)
    }
  } catch {
    // Best effort: the card renders live next time instead.
  }
}

/** Test hook. */
export function __resetWidgetPictures(): void {
  memory.clear()
  missingHosted.clear()
  knownEmpty.clear()
}
