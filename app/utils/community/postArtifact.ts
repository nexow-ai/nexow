// A post's artifact, as the mosaic cards and the post modal read it.
//
// Widget artifacts are narrowed here (the preview sandbox and the mosaic consume
// them as WidgetArtifact). Screen/workspace posts carry a marketplace PREVIEW and
// link posts a link-preview snapshot — different shapes, parsed by the card that
// renders them (MarketplaceAssetPostAttachment / parsePostLinkArtifact) — so they
// travel through untouched. The cast is the seam: consumers that read `.artifact`
// as a widget all guard on `kind` first.
//
// Shared by the Community feed (rows from the community_feed RPC) and a profile's
// Posts / Widgets mosaics (rows from profile_posts), so both dress a post alike.

import type { PostArtifact } from '~/types/profileFeed'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'

export function parsePostArtifact(kind: string, artifact: unknown): PostArtifact | null {
  if (kind === 'widget') return parseWidgetArtifact(artifact)
  if (kind === 'screen' || kind === 'workspace' || kind === 'link') {
    return artifact as PostArtifact
  }
  return null
}
