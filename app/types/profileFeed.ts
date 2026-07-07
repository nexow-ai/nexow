import type { Database } from '~/types/database.types'

export type PublicProfile = Database['public']['Tables']['profiles']['Row']
export type ProfileFeedMedia = Database['public']['Tables']['profile_post_media']['Row']
export type ProfileFeedPostRow = Database['public']['Tables']['profile_posts']['Row']
export type ProfileFeedPost = ProfileFeedPostRow & { media: ProfileFeedMedia[] }

export interface PublicProfileSnapshot {
  profile: PublicProfile | null
  posts: ProfileFeedPost[]
}
