import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { ProfilePrivateColumn } from '~/account/profileColumns'
import type { Database } from '~/types/database.types'
import type { WidgetVersion } from '~/widgets/db'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { PublicSharedScreenSummary } from '~/types/sharedScreens'

/** A `profiles` row as clients may read it — marketplace identity columns are
 *  revoked from anon/authenticated (0138) and blanked on service-role snapshots. */
export type PublicProfile = Omit<
  Database['public']['Tables']['profiles']['Row'],
  ProfilePrivateColumn
>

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
  /** A small downscaled screenshot (JPEG data URL), captured client-side once at
   *  share/publish time — never re-derived from live code. Lets a mosaic tile or
   *  catalogue card show a real picture without mounting the widget's runtime;
   *  absent on legacy artifacts and on captures that failed (falls back to a
   *  placeholder card). */
  thumbnail?: string
  /** The widget's own icon (see ~/widgets/widgetIcon), so a copy still looks like the
   *  widget it came from. Sanitized server-side by sanitize_widget_icon (0192). */
  icon?: WidgetIconSpec
  /** Replayable demo MARKET data (public OHLCV candles only — the privacy
   *  boundary lives in ~/widgets/demoData), recorded while the author ran the
   *  widget and attached at publish. Previews replay it when the reader lacks
   *  the author's connectors. Wire shape is untrusted: always read through
   *  parseWidgetDemoData. */
  demo?: unknown
  /**
   * WHO this widget is, and everyone who has committed to it (see ~/widgets/lineage
   * and ~/widgets/history).
   *
   * Published deliberately, unlike `versions`, which is projected down to the single
   * runnable commit: `lineage` + `history` are metadata (author, time, content hash,
   * fork markers) and carry no prompt, no spend and no historical code. That is what
   * lets an added widget show its whole past — and lets anyone holding a copy trace
   * it back to its inception — without publishing the author's words.
   */
  lineage?: WidgetLineage
  history?: PublicCommit[]
  /** Venue ids the widget uses, captured author-side at publish time (static
   *  code scan + real runtime usage — the runtime half sees auto-detected
   *  providers a viewer-side scan can't). Absent on legacy posts, where the
   *  viewer's own scan of the active code is the fallback. */
  connectors?: string[]
  /** Discovery metadata (AI-completed, author-reviewed at publication). Absent
   *  on legacy posts. */
  description?: string
  category?: string
  tags?: string[]
  /**
   * What the author chose to publish beyond the runnable head.
   *
   * Absent on everything published before the choice existed, and absent means the
   * original boundary: the active version's code, no earlier bodies, no words. Both
   * switches are opt-in and independent — someone may want the whole build history
   * as CODE without publishing what they typed to get there.
   */
  scope?: WidgetPublishScope
  /**
   * The build conversation, when `scope.chat` says so. Prose only: what was asked
   * and what was answered, plus which version each turn produced. Attachments,
   * token spend, reasoning traces and the streaming transients never travel.
   */
  chat?: PublishedChatMessage[]
  /**
   * Which marketplace listing this artifact announces, and whether what arrived is
   * the LOCKED preview rather than the widget (migration 0104).
   *
   * These survive `sanitize_widget_artifact`, which is what lets a community feed
   * card install through the gated `marketplace_asset_install` RPC — counting the
   * install, stamping provenance, and refusing a listing the viewer hasn't paid for
   * — instead of falling back to the legacy post-import path that did none of the
   * three. A locked artifact's `versions` array is empty by construction: the code
   * is not there to run, which is the paywall rather than a rendering decision.
   *
   * Never authoritative. `assetId` addresses an RPC that re-checks entitlement, and
   * `priceUsdc` is a label — checkout is quoted by the server.
   */
  assetId?: string
  rootId?: string
  locked?: boolean
  priceUsdc?: number
  /**
   * The widget's declared HTTP API (app/widgets/apiSpec.ts), as a DRAFT.
   *
   * It travels so a hybrid widget arrives whole — someone who installs it can
   * see what it exposes, and can publish their OWN version of it under their own
   * username with their own connections. What travels is only the shape.
   *
   * `connection` is STRIPPED from every venue step before publishing (see
   * stripApiConnections in ~/widgets/apiPublish): those ids name rows in the
   * author's vault, they are meaningless to anyone else, and the endpoint rows
   * that actually serve are written server-side from the author's own plan —
   * never from anything that travelled.
   *
   * Carrying the spec does NOT carry the API. An installed copy resolves the
   * AUTHOR's live endpoints through its inherited lineage id; publishing this
   * draft is a separate, explicit act by whoever now holds it.
   */
  api?: WidgetApiSpec
}

/**
 * How much of a widget travels with it — the author's answer to "what am I actually
 * handing over?".
 *
 * The three named shapes below are what the publish dialog offers; `WidgetPublishScope`
 * is the wire form they compile down to, kept as independent switches because that is
 * what the payload has always carried and what the server sanitizer echoes.
 *
 *   public    the whole thing: every version's code AND the build conversation, so a
 *             remixer inherits the road to the widget and everyone who walked it.
 *   private   the code only — one version or every version — with nothing anyone typed.
 *   compiled  ONE runnable version, no source rail, no conversation, and marked
 *             not-modifiable: an embeddable program you can install and use, not a
 *             starting point you can take apart.
 *
 * `compiled` is a disclosure floor, not a DRM claim. Code that runs in a browser can be
 * read by whoever runs it; what this guarantees is that the build history and the words
 * behind it were never published, and that the app itself will not offer to edit, re-chat
 * or re-version the copy. Say that plainly rather than implying secrecy that does not exist.
 */
export type WidgetPublishVisibility = 'public' | 'private' | 'compiled'

/** The author's answer to "how much of this goes with it?". */
export interface WidgetPublishScope {
  /** 'latest' publishes the active version alone; 'all' publishes every version's
   *  code, oldest first, so an installer gets the real build history. */
  versions: 'latest' | 'all'
  /** Publish the conversation — and, with it, the prompt on each version. The two
   *  are the same disclosure: a prompt IS what the author typed. */
  chat: boolean
  /**
   * The copy is a finished program, not a source: exactly one version travels, and the
   * installed widget is marked read-only so the app offers no editor, no build chat and
   * no version rail against it.
   *
   * Absent (the default) on everything published before the choice existed, which reads
   * as not-compiled — i.e. nothing about an existing payload changes.
   */
  compiled?: boolean
}

/** One turn of a published build conversation. */
export interface PublishedChatMessage {
  role: 'user' | 'assistant'
  content: string
  /** Epoch ms, when the local record knew it. */
  at?: number
  /** The version this turn produced, so the transcript lines up with the code. */
  versionId?: string
  /** That version's commit id (see ~/widgets/commitId): what an installer's copy matches
   *  the turn back to, since the version id itself is re-minted on install. */
  commitId?: string
  /**
   * WHO said it — the profile id, the username as it was, and an avatar to render.
   *
   * A published thread is not single-author for long: it is installed, added to, and
   * republished as a remix, and the whole point of shipping the conversation is that
   * the next reader can see the argument that produced the code. Without a per-turn
   * author, that merged transcript collapses into one anonymous voice and credits every
   * word to whoever forked it last.
   *
   * Absent on turns typed signed-out / in privacy mode, and on everything published
   * before this existed. `username` is also the profile link (/<username>).
   */
  authorId?: string
  authorUsername?: string
  authorAvatarUrl?: string
}

export type PostArtifact = WidgetArtifact
export type ProfileFeedMedia = Database['public']['Tables']['profile_post_media']['Row']
export type ProfileFeedPostRow = Database['public']['Tables']['profile_posts']['Row']
// `feed_listed` (0104) says whether a post is ADVERTISED in the discover feed —
// a listing-backing post for a bot or a withdrawn asset is not. Profile surfaces
// select their own column list and mostly don't ask for it, so it is optional here
// rather than required: the flag governs one query's WHERE clause, not what a post
// card can render.
export type ProfileFeedPost = Omit<ProfileFeedPostRow, 'artifact' | 'feed_listed' | 'reaction_counts'> & {
  artifact: unknown | null
  feed_listed?: boolean
  /** 0197 emoji → count jsonb (absent before the migration). `unknown` rather than
   *  the recursive Json type, which Vue's ref unwrapping can't instantiate. */
  reaction_counts?: unknown
  media: ProfileFeedMedia[]
}

export interface PublicProfileCounts {
  posts: number
  followers: number
  following: number
}

/** A public moodboard riding in the profile snapshot. Item artifacts stay raw
 *  jsonb here (parsed client-side, like post artifacts). */
export interface PublicBoardSnapshot {
  board: Database['public']['Tables']['profile_boards']['Row']
  items: Array<Omit<Database['public']['Tables']['profile_board_items']['Row'], 'artifact'> & { artifact: unknown }>
}

export interface PublicProfileSnapshot {
  profile: PublicProfile | null
  posts: ProfileFeedPost[]
  /** Public moodboards; optional so cached pre-boards payloads stay valid. */
  boards?: PublicBoardSnapshot[]
  /** Explicitly shared dashboards; optional so cached pre-sharing payloads stay valid. */
  sharedScreens?: PublicSharedScreenSummary[]
  counts: PublicProfileCounts
}

// SSR payload of the /p/<id> post permalink page.
export interface PublicPostSnapshot {
  post: ProfileFeedPost | null
  author: PublicProfile | null
}

// Aggregated Community feed row (from the community_feed RPC): a post enriched
// with its author, counts, and per-viewer flags. `media` arrives as jsonb and is
// parsed to ProfileFeedMedia[] client-side.
export type CommunityFeedRow = Database['public']['Functions']['community_feed']['Returns'][number]

export interface CommunityFeedItem extends Omit<CommunityFeedRow, 'media' | 'artifact' | 'reaction_counts'> {
  media: ProfileFeedMedia[]
  artifact: PostArtifact | null
  /** 0197 emoji → count jsonb; absent on an un-migrated database. */
  reaction_counts?: unknown
  /** The community_feed RPC has none; a profile's own mosaic carries it so its
   *  pinned posts wear a pin. */
  pinned_at?: string | null
}

// The structural post shape the shared CommunityPostCard renders. Both
// ProfileFeedPost (profile surfaces) and CommunityFeedItem (aggregated feed)
// satisfy it — `pinned_at` is optional because the community_feed RPC doesn't
// return it, and `artifact` may be raw jsonb or an already-parsed artifact.
export interface PostCardPost {
  id: string
  profile_id: string
  body: string | null
  kind: string
  artifact: unknown
  /** Audience tier; absent on pre-0078 snapshots (treated as 'public'). */
  visibility?: string | null
  like_count: number
  comment_count: number
  install_count: number
  view_count: number
  pinned_at?: string | null
  created_at: string
  updated_at: string
  media: ProfileFeedMedia[]
}

export type ProfileFeedComment = Database['public']['Tables']['profile_post_comments']['Row']

// A comment joined to its author (fetched separately and merged, since the
// hand-written Database types don't carry PostgREST embed relationships).
export type CommentAuthor = Pick<PublicProfile, 'username' | 'display_name' | 'avatar_url'> & {
  /** The official @nexow account (0176) — shown with a badge in threads. */
  is_official?: boolean
}

export interface CommunityComment extends Omit<ProfileFeedComment, 'artifact' | 'media'> {
  /** A widget the comment answered with (0174): raw jsonb, parsed client-side
   *  like a post's artifact. Absent until 0174 is applied. */
  artifact?: unknown
  /** Gallery rows with expiring, authorized Storage URLs. */
  media?: ProfileFeedMedia[]
  /** Canonical descriptors survive an unavailable/expired signed URL. */
  mediaAttachments?: import('~/utils/community/commentMedia').CommentMediaAttachment[]
  mediaError?: boolean
  author: CommentAuthor | null
  /** Whether the signed-in viewer likes this comment. Merged in by the thread
   *  (one lookup per loaded window), the way community_feed does for posts —
   *  the comment rows themselves carry only the aggregate like_count. */
  liked_by_viewer: boolean
}

// One entry in a profile's public "Community" activity timeline (from the
// profile_activity RPC): the profile published a post, wrote a comment, or liked
// a post. Each row carries a snapshot of the target post so a mosaic tile renders
// standalone. `media` arrives as jsonb and is parsed to ProfileFeedMedia[].
export type ProfileActivityKind = 'post' | 'comment' | 'like'
export type ProfileActivityRow = Database['public']['Functions']['profile_activity']['Returns'][number]

export interface ProfileActivityItem extends Omit<ProfileActivityRow, 'activity_type' | 'media'> {
  activity_type: ProfileActivityKind
  media: ProfileFeedMedia[]
}

export type ProfileNotification = Database['public']['Tables']['profile_notifications']['Row']

// A notification joined to the acting user (fetched + merged, like comments).
export interface CommunityNotification extends ProfileNotification {
  actor: CommentAuthor | null
}

// A connection request (0091) joined to the OTHER participant — the requester on
// an incoming row, the recipient on an outgoing one — so a card renders without
// the caller knowing which side of the pair it is looking at.
export type ProfileConnectionRequestRow =
  Database['public']['Tables']['profile_connection_requests']['Row']

export interface ConnectionRequest extends ProfileConnectionRequestRow {
  person: (CommentAuthor & { id: string }) | null
}
