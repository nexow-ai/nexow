// Moodboards CRUD + display hydration. Backed by the public profile_boards /
// profile_board_items tables — reads go straight through PostgREST under RLS
// (public boards for everyone, private ones for their owner), so viewer and
// owner surfaces share the same load path. Writes are owner-only and
// auth-gated at the call site (anon taps open the signup modal).
//
// Pinned posts store only a post_id reference: they are hydrated live via
// hydratePinnedPosts, so a pin can never go stale and deleted posts vanish
// through the FK cascade. Widget items snapshot the entry's ACTIVE version;
// the DB trigger sanitizes at rest regardless (0065 boundary).

import type { Database, Json } from '~/types/database.types'
import type { BoardLinkMeta, HydratedPinnedPost, ProfileBoard, ProfileBoardItem, ProfileBoardItemRow } from '~/types/boards'
import type { ProfileFeedMedia } from '~/types/profileFeed'
import type { TileSpan } from '~/utils/community/tileSpan'
import { parseBoardLinkMeta } from '~/utils/community/boardLink'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import type { LibraryEntry } from '~/widgets/db'

/** Live sandboxes are real iframes — bound how many one board can hold. */
export const MAX_BOARD_WIDGETS = 12
const MAX_BOARD_MEDIA_BYTES = 50 * 1024 * 1024

type MediaKind = 'image' | 'video'

function mediaKind(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  return null
}

function message(err: { message?: string } | null, fallback: string): string {
  return err?.message?.trim() || fallback
}

function parseItem(row: ProfileBoardItemRow): ProfileBoardItem {
  const { artifact, meta, ...rest } = row
  return {
    ...rest,
    artifact: row.kind === 'widget' ? parseWidgetArtifact(artifact) : null,
    meta: row.kind === 'link' ? parseBoardLinkMeta(meta) : null
  }
}

export function useProfileBoards() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const { openAuth } = useAuthModal()

  /** The signed-in user's own boards (the You tab / board picker). */
  const boards = useState<ProfileBoard[]>('nexow-profile-boards', () => [])
  const itemsByBoard = useState<Record<string, ProfileBoardItem[]>>('nexow-profile-board-items', () => ({}))
  /** Every saved link across every board, newest first — the "Saved" surface. */
  const savedLinks = useState<ProfileBoardItem[]>('nexow-saved-links', () => [])
  const loading = ref(false)

  function requireUid(): string | null {
    const uid = auth.userId.value
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!uid && !auth.isAuthenticated.value) openAuth('email')
    return uid
  }

  async function loadOwnBoards(): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      boards.value = []
      return {}
    }
    loading.value = true
    try {
      const { data, error: err } = await supabase
        .from('profile_boards')
        .select('*')
        .eq('profile_id', uid)
        .order('position', { ascending: true })
        .order('created_at', { ascending: true })
      if (err) return { error: message(err, 'Could not load boards') }
      boards.value = data ?? []
      return {}
    } finally {
      loading.value = false
    }
  }

  async function loadItems(boardId: string): Promise<{ error?: string }> {
    const { data, error: err } = await supabase
      .from('profile_board_items')
      .select('*')
      .eq('board_id', boardId)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
    if (err) return { error: message(err, 'Could not load board items') }
    itemsByBoard.value = { ...itemsByBoard.value, [boardId]: (data ?? []).map(parseItem) }
    return {}
  }

  function itemsFor(boardId: string): ProfileBoardItem[] {
    return itemsByBoard.value[boardId] ?? []
  }

  /** Everything saved from other platforms, across every board, newest first.
   *  Boards answer "what did I collect about X"; this answers "what did I save
   *  last night", which is the question you actually have after a week of
   *  sharing reels in. Bounded — this is a recent feed, not an archive view. */
  async function loadSavedLinks(limit = 200): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      savedLinks.value = []
      return {}
    }
    loading.value = true
    try {
      const { data, error: err } = await supabase
        .from('profile_board_items')
        .select('*')
        .eq('profile_id', uid)
        .eq('kind', 'link')
        .order('created_at', { ascending: false })
        .limit(limit)
      if (err) return { error: message(err, 'Could not load saved links') }
      savedLinks.value = (data ?? []).map(parseItem)
      return {}
    } finally {
      loading.value = false
    }
  }

  async function createBoard(title: string): Promise<{ board?: ProfileBoard, error?: string }> {
    const uid = requireUid()
    if (!uid) return { error: 'notSignedIn' }
    const trimmed = title.trim().slice(0, 80)
    if (!trimmed) return { error: 'emptyTitle' }
    const { data, error: err } = await supabase
      .from('profile_boards')
      .insert({ profile_id: uid, title: trimmed, position: boards.value.length })
      .select()
      .single()
    if (err || !data) return { error: message(err, 'Could not create board') }
    boards.value = [...boards.value, data]
    return { board: data }
  }

  async function renameBoard(board: ProfileBoard, title: string): Promise<{ error?: string }> {
    if (!requireUid()) return { error: 'notSignedIn' }
    const trimmed = title.trim().slice(0, 80)
    if (!trimmed) return { error: 'emptyTitle' }
    const { error: err } = await supabase
      .from('profile_boards')
      .update({ title: trimmed })
      .eq('id', board.id)
    if (err) return { error: message(err, 'Could not rename board') }
    board.title = trimmed
    boards.value = [...boards.value]
    return {}
  }

  async function setVisibility(board: ProfileBoard, visibility: 'public' | 'private'): Promise<{ error?: string }> {
    if (!requireUid()) return { error: 'notSignedIn' }
    const { error: err } = await supabase
      .from('profile_boards')
      .update({ visibility })
      .eq('id', board.id)
    if (err) return { error: message(err, 'Could not update board visibility') }
    board.visibility = visibility
    boards.value = [...boards.value]
    return {}
  }

  async function deleteBoard(board: ProfileBoard): Promise<{ error?: string }> {
    if (!requireUid()) return { error: 'notSignedIn' }
    // Collect uploaded files before the cascade removes the item rows.
    const paths = itemsFor(board.id)
      .map((item) => item.storage_path)
      .filter((path): path is string => !!path)
    const { error: err } = await supabase.from('profile_boards').delete().eq('id', board.id)
    if (err) return { error: message(err, 'Could not delete board') }
    boards.value = boards.value.filter((b) => b.id !== board.id)
    const { [board.id]: _removed, ...rest } = itemsByBoard.value
    itemsByBoard.value = rest
    if (paths.length) void supabase.storage.from('profile-posts').remove(paths)
    return {}
  }

  async function addWidgetItem(boardId: string, entry: LibraryEntry): Promise<{ error?: string }> {
    const uid = requireUid()
    if (!uid) return { error: 'notSignedIn' }
    const current = itemsFor(boardId)
    if (current.filter((item) => item.kind === 'widget').length >= MAX_BOARD_WIDGETS) {
      return { error: 'widgetLimit' }
    }
    // Snapshot the active version only — boards show what runs, not history.
    const activeVersion = entry.versions.find((v) => v.id === entry.activeVersionId)
      ?? entry.versions[entry.versions.length - 1]
    if (!activeVersion) return { error: 'noVersion' }
    const artifact = {
      kind: 'widget',
      title: entry.title,
      versions: [activeVersion],
      activeVersionId: activeVersion.id
    }
    const { data, error: err } = await supabase
      .from('profile_board_items')
      .insert({
        board_id: boardId,
        profile_id: uid,
        kind: 'widget',
        artifact: artifact as unknown as Json,
        position: current.length
      })
      .select()
      .single()
    if (err || !data) return { error: message(err, 'Could not add the widget') }
    itemsByBoard.value = { ...itemsByBoard.value, [boardId]: [...current, parseItem(data)] }
    return {}
  }

  async function addMediaItem(boardId: string, file: File): Promise<{ error?: string }> {
    const uid = requireUid()
    if (!uid) return { error: 'notSignedIn' }
    const kind = mediaKind(file)
    if (!kind) return { error: 'unsupported' }
    if (file.size > MAX_BOARD_MEDIA_BYTES) return { error: 'tooLarge' }
    const current = itemsFor(boardId)

    const ext = (file.name.split('.').pop() || kind).toLowerCase().replace(/[^a-z0-9]/g, '') || kind
    const path = `${uid}/boards/${boardId}/${current.length}-${Date.now()}.${ext}`
    const { error: uploadErr } = await supabase.storage
      .from('profile-posts')
      .upload(path, file, { cacheControl: '3600', contentType: file.type || undefined })
    if (uploadErr) return { error: message(uploadErr, 'Could not upload media') }
    const { data: urlData } = supabase.storage.from('profile-posts').getPublicUrl(path)

    const { data, error: err } = await supabase
      .from('profile_board_items')
      .insert({
        board_id: boardId,
        profile_id: uid,
        kind,
        url: urlData.publicUrl,
        storage_path: path,
        position: current.length
      })
      .select()
      .single()
    if (err || !data) return { error: message(err, 'Could not add media') }
    itemsByBoard.value = { ...itemsByBoard.value, [boardId]: [...current, parseItem(data)] }
    return {}
  }

  /** Save a third-party link (TikTok/Instagram/YouTube/any page) to a board.
   *  `meta` is the preview snapshot from /api/boards/resolve-link — optional,
   *  because a link with no readable preview must still be savable. */
  async function addLinkItem(
    boardId: string,
    url: string,
    meta?: BoardLinkMeta | null
  ): Promise<{ item?: ProfileBoardItem, error?: string }> {
    const uid = requireUid()
    if (!uid) return { error: 'notSignedIn' }
    const target = url.trim()
    if (!/^https:\/\/\S+$/i.test(target)) return { error: 'invalidUrl' }

    // The share route saves into boards it never opened, so its item list may
    // not be loaded yet — without this, `position` would collide on 0 and the
    // duplicate check would never see anything.
    if (!itemsByBoard.value[boardId]) {
      const { error: loadErr } = await loadItems(boardId)
      if (loadErr) return { error: loadErr }
    }
    const current = itemsFor(boardId)
    if (current.some((item) => item.kind === 'link' && item.url === target)) {
      return { error: 'alreadySaved' }
    }

    const { data, error: err } = await supabase
      .from('profile_board_items')
      .insert({
        board_id: boardId,
        profile_id: uid,
        kind: 'link',
        url: target,
        meta: (meta ?? null) as unknown as Json,
        position: current.length
      })
      .select()
      .single()
    if (err || !data) return { error: message(err, 'Could not save the link') }
    const item = parseItem(data)
    itemsByBoard.value = { ...itemsByBoard.value, [boardId]: [...current, item] }
    return { item }
  }

  async function pinPost(boardId: string, postId: string): Promise<{ error?: string }> {
    const uid = requireUid()
    if (!uid) return { error: 'notSignedIn' }
    const current = itemsFor(boardId)
    if (current.some((item) => item.kind === 'post' && item.post_id === postId)) {
      return { error: 'alreadyPinned' }
    }
    const { data, error: err } = await supabase
      .from('profile_board_items')
      .insert({
        board_id: boardId,
        profile_id: uid,
        kind: 'post',
        post_id: postId,
        position: current.length
      })
      .select()
      .single()
    if (err || !data) return { error: message(err, 'Could not save the post') }
    itemsByBoard.value = { ...itemsByBoard.value, [boardId]: [...current, parseItem(data)] }
    return {}
  }

  async function removeItem(item: ProfileBoardItem): Promise<{ error?: string }> {
    if (!requireUid()) return { error: 'notSignedIn' }
    const { error: err } = await supabase.from('profile_board_items').delete().eq('id', item.id)
    if (err) return { error: message(err, 'Could not remove the item') }
    itemsByBoard.value = {
      ...itemsByBoard.value,
      [item.board_id]: itemsFor(item.board_id).filter((it) => it.id !== item.id)
    }
    if (item.storage_path) void supabase.storage.from('profile-posts').remove([item.storage_path])
    return {}
  }

  async function updateItemSpan(item: ProfileBoardItem, span: TileSpan): Promise<{ error?: string }> {
    if (!requireUid()) return { error: 'notSignedIn' }
    const { error: err } = await supabase
      .from('profile_board_items')
      .update({ span_x: span.x, span_y: span.y })
      .eq('id', item.id)
    if (err) return { error: message(err, 'Could not resize the item') }
    item.span_x = span.x
    item.span_y = span.y
    itemsByBoard.value = { ...itemsByBoard.value }
    return {}
  }

  /** Join pinned posts to their live post rows + author identity + media.
   *  Returns a map keyed by post id; pins whose post was deleted are absent. */
  async function hydratePinnedPosts(items: ProfileBoardItem[]): Promise<Map<string, HydratedPinnedPost>> {
    const ids = [...new Set(
      items.filter((item) => item.kind === 'post' && item.post_id).map((item) => item.post_id!)
    )]
    const hydrated = new Map<string, HydratedPinnedPost>()
    if (!ids.length) return hydrated

    const [postsRes, mediaRes] = await Promise.all([
      supabase.from('profile_posts').select('*').in('id', ids),
      supabase.from('profile_post_media').select('*').in('post_id', ids)
    ])
    const posts = postsRes.data ?? []
    const authorIds = [...new Set(posts.map((post) => post.profile_id))]
    const { data: authors } = authorIds.length
      ? await supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', authorIds)
      : { data: [] }

    const mediaByPost = new Map<string, ProfileFeedMedia[]>()
    for (const media of mediaRes.data ?? []) {
      const list = mediaByPost.get(media.post_id) ?? []
      list.push(media)
      mediaByPost.set(media.post_id, list)
    }
    const authorById = new Map((authors ?? []).map((author) => [author.id, author]))

    for (const post of posts) {
      const author = authorById.get(post.profile_id)
      hydrated.set(post.id, {
        ...post,
        media: (mediaByPost.get(post.id) ?? []).sort((a, b) => a.position - b.position),
        author_username: author?.username ?? null,
        author_display_name: author?.display_name ?? null,
        author_avatar_url: author?.avatar_url ?? null
      })
    }
    return hydrated
  }

  return {
    boards,
    itemsByBoard,
    savedLinks,
    loading,
    loadOwnBoards,
    loadItems,
    loadSavedLinks,
    itemsFor,
    createBoard,
    renameBoard,
    setVisibility,
    deleteBoard,
    addWidgetItem,
    addMediaItem,
    addLinkItem,
    pinPost,
    removeItem,
    updateItemSpan,
    hydratePinnedPosts
  }
}
