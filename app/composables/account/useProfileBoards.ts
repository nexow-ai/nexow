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
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'

// One subscription per tab: the You tab, the board picker, BoardView and the /share
// page all open this composable over the same useState singletons, so they share the
// feed rather than opening one channel each.
let boardsChannel: LiveChannel | null = null
let boardsChannelUserId: string | null = null
let boardsRefreshTimer: ReturnType<typeof setTimeout> | null = null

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
  /** Has this tab ever loaded the Saved feed? An empty list is not the same as an
   *  unloaded one, and the live refresh below must not resurrect it for a surface
   *  nobody opened — nor skip it because the last read found nothing. */
  const savedLinksLoaded = useState<boolean>('nexow-saved-links-loaded', () => false)
  const loading = ref(false)

  function requireUid(): string | null {
    const uid = auth.userId.value
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!uid && !auth.isAuthenticated.value) openAuth('email')
    return uid
  }

  /** `silent` skips the spinner flag: a realtime refresh repaints in place, and
   *  flipping `loading` under a board the user is looking at flashes its skeleton. */
  async function loadOwnBoards(opts?: { silent?: boolean }): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      boards.value = []
      return {}
    }
    if (!opts?.silent) loading.value = true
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
      if (!opts?.silent) loading.value = false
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
  async function loadSavedLinks(limit = 200, opts?: { silent?: boolean }): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      savedLinks.value = []
      return {}
    }
    if (!opts?.silent) loading.value = true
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
      savedLinksLoaded.value = true
      return {}
    } finally {
      if (!opts?.silent) loading.value = false
    }
  }

  /**
   * Re-read exactly what this tab is showing: the board list, the items of every
   * board it has opened, and the Saved feed if it was ever loaded. Silent, because
   * this runs behind the user's back.
   */
  async function refreshBoardsNow(): Promise<void> {
    if (!auth.userId.value) return
    const openBoards = Object.keys(itemsByBoard.value)
    await Promise.all([
      loadOwnBoards({ silent: true }),
      savedLinksLoaded.value ? loadSavedLinks(200, { silent: true }) : Promise.resolve({}),
      ...openBoards.map((id) => loadItems(id))
    ])
  }

  /** Coalesce bursts — dropping three links from a phone lands as three inserts, and
   *  a board delete cascades its items. */
  function scheduleBoardsRefresh() {
    if (boardsRefreshTimer) return
    boardsRefreshTimer = setTimeout(() => {
      boardsRefreshTimer = null
      void refreshBoardsNow()
    }, 300)
  }

  /**
   * Subscribe the owner's boards + items.
   *
   * Migration 0070 put both tables in the realtime publication and left the client
   * for later ("live boards are a migration-free follow-up") — this is that client.
   * Without it a link saved from the phone's share sheet, a board created on the
   * laptop, or a tile resized on either sat invisible on every other device until the
   * panel was reopened, which is the one flow (share on phone → look on desktop)
   * boards exist for.
   *
   * Payloads are ignored: an item's `artifact` can be 200 KB and truncate at the
   * realtime record cap, so every event means "re-read what's on screen".
   */
  function startBoardsFeed(userId: string) {
    if (!userId) return
    if (boardsChannel && boardsChannelUserId === userId) return
    if (boardsChannel) stopBoardsFeed()
    boardsChannelUserId = userId
    boardsChannel = startLiveChannel({
      name: `profile-boards:${userId}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'profile_boards', filter: `profile_id=eq.${userId}` },
            () => scheduleBoardsRefresh()
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'profile_board_items', filter: `profile_id=eq.${userId}` },
            () => scheduleBoardsRefresh()
          ),
      // Realtime replays nothing a dead socket missed, so the rejoin has to ASK. This
      // is also what converges a database that predates 0085, where a DELETE's old
      // record has no profile_id to match the filter with.
      onResync: () => {
        if (boardsChannelUserId === userId) scheduleBoardsRefresh()
      }
    })
  }

  function stopBoardsFeed() {
    if (boardsRefreshTimer) {
      clearTimeout(boardsRefreshTimer)
      boardsRefreshTimer = null
    }
    if (boardsChannel) {
      boardsChannel.stop()
      boardsChannel = null
      boardsChannelUserId = null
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
    // DB trigger clears featured on private; mirror locally so the You tab
    // doesn't keep showing a star on a board that is no longer public.
    if (visibility === 'private') board.is_featured = false
    boards.value = [...boards.value]
    return {}
  }

  /** Mark (or unmark) one board as the profile's featured public board. Only one
   *  per profile — clearing siblings first keeps the partial unique index happy.
   *  Featuring also forces public so the public page can show it. */
  async function setFeatured(board: ProfileBoard, featured: boolean): Promise<{ error?: string }> {
    const uid = requireUid()
    if (!uid) return { error: 'notSignedIn' }
    if (featured) {
      if (board.visibility !== 'public') {
        const vis = await setVisibility(board, 'public')
        if (vis.error) return vis
      }
      const { error: clearErr } = await supabase
        .from('profile_boards')
        .update({ is_featured: false })
        .eq('profile_id', uid)
        .eq('is_featured', true)
      if (clearErr) return { error: message(clearErr, 'Could not update featured board') }
      const { error: err } = await supabase
        .from('profile_boards')
        .update({ is_featured: true })
        .eq('id', board.id)
      if (err) return { error: message(err, 'Could not update featured board') }
      for (const row of boards.value) row.is_featured = row.id === board.id
      boards.value = [...boards.value]
      return {}
    }
    const { error: err } = await supabase
      .from('profile_boards')
      .update({ is_featured: false })
      .eq('id', board.id)
    if (err) return { error: message(err, 'Could not update featured board') }
    board.is_featured = false
    boards.value = [...boards.value]
    return {}
  }

  /** Public boards for any profile (RLS: visibility=public, or own private).
   *  Used by the in-app profile peek; the SSR public page uses the API snapshot. */
  async function loadPublicBoards(profileId: string): Promise<{
    boards: Array<{ board: ProfileBoard, items: ProfileBoardItem[] }>
    error?: string
  }> {
    const { data, error: err } = await supabase
      .from('profile_boards')
      .select('*')
      .eq('profile_id', profileId)
      .eq('visibility', 'public')
      .order('is_featured', { ascending: false })
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
    if (err) return { boards: [], error: message(err, 'Could not load boards') }
    const list = data ?? []
    if (!list.length) return { boards: [] }
    const { data: items, error: itemsErr } = await supabase
      .from('profile_board_items')
      .select('*')
      .in('board_id', list.map((board) => board.id))
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
    if (itemsErr) return { boards: [], error: message(itemsErr, 'Could not load board items') }
    const byBoard = new Map<string, ProfileBoardItem[]>()
    for (const item of items ?? []) {
      const parsed = parseItem(item)
      const bucket = byBoard.get(item.board_id) ?? []
      bucket.push(parsed)
      byBoard.set(item.board_id, bucket)
    }
    return {
      boards: list.map((board) => ({ board, items: byBoard.get(board.id) ?? [] }))
    }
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
    setFeatured,
    loadPublicBoards,
    deleteBoard,
    addWidgetItem,
    addMediaItem,
    addLinkItem,
    pinPost,
    removeItem,
    updateItemSpan,
    hydratePinnedPosts,
    startBoardsFeed,
    stopBoardsFeed,
    refreshBoardsNow
  }
}
