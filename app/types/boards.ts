import type { Database } from '~/types/database.types'
import type { PostCardPost, WidgetArtifact } from '~/types/profileFeed'

// Moodboards: per-profile boards mixing live widgets, uploaded images/videos
// and pinned community posts. Rows come from the public profile_boards /
// profile_board_items tables (RLS: public boards readable by everyone,
// private ones owner-only).

export type ProfileBoard = Database['public']['Tables']['profile_boards']['Row']
export type ProfileBoardItemRow = Database['public']['Tables']['profile_board_items']['Row']

export type BoardVisibility = 'public' | 'private'
export type BoardItemKind = 'image' | 'video' | 'widget' | 'post'

/** An item row with its widget artifact parsed (null for non-widget kinds or
 *  an unparsable payload). */
export interface ProfileBoardItem extends Omit<ProfileBoardItemRow, 'artifact'> {
  artifact: WidgetArtifact | null
}

export interface BoardWithItems {
  board: ProfileBoard
  items: ProfileBoardItem[]
}

/** A pinned community post hydrated live for display: the post row joined
 *  client-side to its author identity and media. */
export interface HydratedPinnedPost extends PostCardPost {
  author_username: string | null
  author_display_name: string | null
  author_avatar_url: string | null
}
