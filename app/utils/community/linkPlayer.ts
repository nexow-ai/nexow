// How much room a player needs. Third-party embeds do NOT adapt to the box we
// give them — each one ships a fixed layout at a shape of its own — so the host
// has to reserve the right one or the frame either crops the content or leaves a
// black band under it. A phone-shaped Reel in a 16:9 slot is the ugly case this
// table exists to avoid.

import type { EmbeddedMedia } from '~/widgets/embedMedia'

/** Widescreen video, and the fallback for anything unrecognised. */
const LANDSCAPE = 'aspect-video w-full'

const BY_PROVIDER: Record<string, string> = {
  // Vertical video, capped so one Reel doesn't eat the whole column.
  tiktok: 'mx-auto aspect-[9/16] w-full max-w-[340px]',
  instagram: 'mx-auto aspect-[4/5] min-h-[440px] w-full max-w-[420px]',
  // Text posts: their own scrollable card, tall rather than wide.
  x: 'mx-auto h-[520px] w-full max-w-[520px]',
  linkedin: 'mx-auto h-[540px] w-full max-w-[540px]',
  // Audio players are strips, not frames.
  spotify: 'h-[152px] w-full',
  soundcloud: 'h-[166px] w-full'
}

/** Spotify's compact strip only fits a single track/episode; a whole album or
 *  playlist renders its track list and needs the tall player. */
const SPOTIFY_TALL_RE = /\/embed\/(album|playlist|show|artist)\//

export function playerFrameClass(media: EmbeddedMedia): string {
  if (media.provider === 'spotify' && SPOTIFY_TALL_RE.test(media.url)) return 'h-[352px] w-full'
  return BY_PROVIDER[media.provider] ?? LANDSCAPE
}
