// Which reels get what, around the one on screen.
//
// The vertical feed (ExploreReelsView) keeps one post per screen. Scrolling at a
// normal pace must never show a slide still loading, and a long session must not
// keep every video element and sandbox it has passed alive. Each slide is staged by
// its distance from the active one:
//
//   live  the slide on screen: video plays, widget runs.
//   next  the one below: its widget is mounted (paused) and its video buffers, so
//         the swipe lands on something already running.
//   near  a couple behind, a few ahead: real elements, but videos fetch nothing
//         past their poster.
//   far   everything else: just the still (a lazy <img>), no <video>, no sandbox.
//
// The stills of the next REEL_PRELOAD_AHEAD slides are fetched and decoded ahead
// (reelsToWarm), so a slide's first paint is from cache.

import type { CommunityFeedItem } from '~/types/profileFeed'
import { mediaPosterUrl } from '~/utils/community/postVideoPoster'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'

export const REEL_PRELOAD_AHEAD = 3
export const REEL_KEEP_BEHIND = 2
export const REEL_KEEP_AHEAD = 3

export type ReelStage = 'live' | 'next' | 'near' | 'far'

export function reelStage(index: number, active: number): ReelStage {
  if (index === active) return 'live'
  if (index === active + 1) return 'next'
  if (index >= active - REEL_KEEP_BEHIND && index <= active + REEL_KEEP_AHEAD) return 'near'
  return 'far'
}

type StillSource = Pick<CommunityFeedItem, 'kind' | 'artifact' | 'media'>

/** The picture a slide paints before anything else: a photo, a video's poster, a
 *  widget's captured thumbnail — or null when it has none (a video made before
 *  posters, a widget never photographed). */
export function reelStill(item: StillSource, mediaIndex = 0): string | null {
  const media = item.media?.[mediaIndex]
  if (media) {
    if (media.media_type === 'image') return media.url || null
    return mediaPosterUrl(media) ?? null
  }
  if (item.kind === 'widget') {
    const thumb = parseWidgetArtifact(item.artifact)?.thumbnail
    return typeof thumb === 'string' && thumb ? thumb : null
  }
  return null
}

/** The stills worth fetching now: the next `ahead` slides after the active one. */
export function reelsToWarm(items: StillSource[], active: number, ahead = REEL_PRELOAD_AHEAD): string[] {
  const urls: string[] = []
  for (let i = active + 1; i <= active + ahead && i < items.length; i++) {
    const url = reelStill(items[i]!)
    if (url) urls.push(url)
  }
  return urls
}

/** `preload` for a slide's video: buffer what is about to play, fetch nothing for
 *  the rest beyond what paints a frame (the poster when there is one, else the
 *  metadata the first-frame fragment needs). */
export function reelVideoPreload(stage: ReelStage, hasPoster: boolean): 'auto' | 'metadata' | 'none' {
  if (stage === 'live' || stage === 'next') return 'auto'
  return hasPoster ? 'none' : 'metadata'
}
