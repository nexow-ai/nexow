import type { Database } from '~/types/database.types'
import type { WidgetVersion } from '~/widgets/db'

export type PublicProfile = Database['public']['Tables']['profiles']['Row']

// A shareable Nexow artifact carried by a post (marketplace seam). v1 = a library
// widget snapshot (add-to-library is a saveToLibrary call); future kinds (group,
// dashboard) extend the union.
export interface WidgetArtifact {
  kind: 'widget'
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  /** Sanitized community feed payloads carry the count without full history. */
  versionCount?: number
}

export type PostArtifact = WidgetArtifact
export type ProfileFeedMedia = Database['public']['Tables']['profile_post_media']['Row']
export type ProfileFeedPostRow = Database['public']['Tables']['profile_posts']['Row']
export type ProfileFeedPost = Omit<ProfileFeedPostRow, 'artifact'> & {
  artifact: unknown | null
  media: ProfileFeedMedia[]
}

export interface PublicProfileSnapshot {
  profile: PublicProfile | null
  posts: ProfileFeedPost[]
}

// Aggregated Community feed row (from the community_feed RPC): a post enriched
// with its author, counts, and per-viewer flags. `media` arrives as jsonb and is
// parsed to ProfileFeedMedia[] client-side.
export type CommunityFeedRow = Database['public']['Functions']['community_feed']['Returns'][number]

export interface CommunityFeedItem extends Omit<CommunityFeedRow, 'media' | 'artifact'> {
  media: ProfileFeedMedia[]
  artifact: PostArtifact | null
}

export type ProfileFeedComment = Database['public']['Tables']['profile_post_comments']['Row']

// A comment joined to its author (fetched separately and merged, since the
// hand-written Database types don't carry PostgREST embed relationships).
export type CommentAuthor = Pick<PublicProfile, 'username' | 'display_name' | 'avatar_url'>

export interface CommunityComment extends ProfileFeedComment {
  author: CommentAuthor | null
}

export type ProfileNotification = Database['public']['Tables']['profile_notifications']['Row']

// A notification joined to the acting user (fetched + merged, like comments).
export interface CommunityNotification extends ProfileNotification {
  actor: CommentAuthor | null
}
