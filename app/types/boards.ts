import type { Database } from '~/types/database.types'
import type { PostCardPost, WidgetArtifact } from '~/types/profileFeed'

// Moodboards: per-profile boards mixing live widgets, uploaded images/videos
// and pinned community posts. Rows come from the public profile_boards /
// profile_board_items tables (RLS: public boards readable by everyone,
// private ones owner-only).

export type ProfileBoard = Database['public']['Tables']['profile_boards']['Row']
export type ProfileBoardItemRow = Database['public']['Tables']['profile_board_items']['Row']

export type BoardVisibility = 'public' | 'private'
export type BoardItemKind = 'image' | 'video' | 'widget' | 'post' | 'link'

/** Preview snapshot for a kind='link' item — a TikTok/Instagram/YouTube (or any
 *  web) page saved from a share sheet. Resolved server-side once, at save time:
 *  third-party pages cannot be re-read on every render, and the source may
 *  vanish. The tile always links back to `url`. */
export interface BoardLinkMeta {
  /** Detected source: 'youtube' | 'tiktok' | 'instagram' | … | 'web'. */
  provider: string
  title?: string
  description?: string
  thumbnailUrl?: string
  authorName?: string
  siteName?: string
  /** The site's own favicon — the "logo" for a page whose brand we don't know. */
  iconUrl?: string
  /** The URL after redirects (short links like vm.tiktok.com resolve here). */
  canonicalUrl?: string
}

/** An item row with its JSON payloads parsed: `artifact` for widgets, `meta`
 *  for saved links (both null for the other kinds or an unparsable payload). */
export interface ProfileBoardItem extends Omit<ProfileBoardItemRow, 'artifact' | 'meta'> {
  artifact: WidgetArtifact | null
  meta: BoardLinkMeta | null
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
