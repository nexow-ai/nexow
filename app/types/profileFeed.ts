import type { Database } from '~/types/database.types'

export type PublicProfile = Database['public']['Tables']['profiles']['Row']
export type ProfileFeedMedia = Database['public']['Tables']['profile_post_media']['Row']
export type ProfileFeedPostRow = Database['public']['Tables']['profile_posts']['Row']
export type ProfileFeedPost = ProfileFeedPostRow & { media: ProfileFeedMedia[] }

export interface PublicProfileSnapshot {
  profile: PublicProfile | null
  posts: ProfileFeedPost[]
}

// Aggregated Community feed row (from the community_feed RPC): a post enriched
// with its author, counts, and per-viewer flags. `media` arrives as jsonb and is
// parsed to ProfileFeedMedia[] client-side.
export type CommunityFeedRow = Database['public']['Functions']['community_feed']['Returns'][number]

export interface CommunityFeedItem extends Omit<CommunityFeedRow, 'media'> {
  media: ProfileFeedMedia[]
}

export type ProfileFeedComment = Database['public']['Tables']['profile_post_comments']['Row']
