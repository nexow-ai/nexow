// Community Chat's "my rooms" list: the Main room (always present, pinned
// first, no membership row — see 0121_chat_rooms.sql) plus every public/
// private room the viewer belongs to, newest activity first. Unread mirrors
// useDmGroups' rule (activity past the viewer's own read cursor, not sent by
// them) but only applies to rooms with a membership row — Main has no
// last_read_at to compare against, so it's never flagged unread.
//
// Singleton (module-level refs) like useDmGroups; CommunityPanel drives
// load/start/stop off panel-open + auth.
//
// Realtime PATCHES the list instead of reloading it. Main is in everyone's list, so a
// reload per chat_rooms change meant every open list ran three queries for every message
// anyone sent in Main (and, unfiltered, in any public room). Now: a chat_rooms UPDATE for a
// listed room is applied from the event's row; only joining or leaving a room reloads.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'
import { fetchOnlineCounts } from '~/utils/community/roomPresence'

export type ChatRoomKind = 'main' | 'public' | 'private'
/** The viewer's role in a room (chat_room_members.role); null in Main, where nobody has one. */
export type ChatRoomRole = 'owner' | 'moderator' | 'member'
type RoomRow = Database['public']['Tables']['chat_rooms']['Row']
export type ChatRoomNotifyLevel = 'all' | 'mentions' | 'none'

export interface ChatRoomSummary {
  id: string
  kind: ChatRoomKind
  title: string
  description: string | null
  creatorId: string | null
  memberCount: number
  coverUrl: string | null
  coverKind: 'image' | 'video' | null
  messageCount: number
  assetCount: number
  /** Active in the last 2 minutes (chat_room_presence) — see roomPresence.ts. */
  onlineCount: number
  createdAt: string
  lastMessageAt: string
  lastMessagePreview: string | null
  /** The viewer sent the last message ("You: " prefix, never unread). */
  lastMessageMine: boolean
  unread: boolean
  /** When the room went live (a session is open), else null — 0205's chat_rooms.live_started_at. */
  liveStartedAt: string | null
  /** The open session's id (matches its `live` message's media_meta.sessionId). */
  liveSessionId: string | null
  /** The viewer's role — the source of truth for owner-only actions (creatorId isn't:
   *  ownership moves to another member when the owner leaves). */
  viewerRole: ChatRoomRole | null
  /** One message per this many seconds for members (0 = off; 0208). */
  slowModeSeconds: number
  /** What this room may notify the viewer about (0209; Main has no membership row). */
  notifyLevel: ChatRoomNotifyLevel
  /** What the room is about (0210; one of ROOM_CATEGORIES, or null). */
  category: string | null
  /** The next announced live, for the countdown (0211). */
  nextLiveAt: string | null
  nextLiveScheduleId: string | null
  /** A live screen pinned to the room (0212). */
  screenSessionId: string | null
}

const rooms = ref<ChatRoomSummary[]>([])
const loading = ref(false)

let channel: RealtimeChannel | null = null
let channelSeq = 0
let subscribedIds = ''
let realtimeWanted = false
/** The viewer's membership per listed room, kept for in-place patches. */
const readAtById = new Map<string, string | null>()
const roleById = new Map<string, ChatRoomRole>()
const notifyById = new Map<string, ChatRoomNotifyLevel>()

function notifyLevelOf(value: unknown): ChatRoomNotifyLevel {
  return value === 'mentions' || value === 'none' ? value : 'all'
}

const unreadRoomCount = computed(() => rooms.value.filter((r) => r.unread).length)

/** A row's live_started_at, tolerating a database without 0205 yet. */
export function liveStartedAtOf(row: object): string | null {
  const value = (row as { live_started_at?: unknown }).live_started_at
  return typeof value === 'string' ? value : null
}

/** A row's live_session_id, tolerating a database without 0205 yet. */
export function liveSessionIdOf(row: object): string | null {
  const value = (row as { live_session_id?: unknown }).live_session_id
  return typeof value === 'string' ? value : null
}

/** A row's slow_mode_seconds, tolerating a database without 0208 yet. */
export function slowModeOf(row: object): number {
  const value = (row as { slow_mode_seconds?: unknown }).slow_mode_seconds
  return typeof value === 'number' && value > 0 ? value : 0
}

function roleOf(value: unknown): ChatRoomRole | null {
  return value === 'owner' || value === 'moderator' || value === 'member' ? value : null
}

/** A chat_rooms row as the list shows it, for viewer `uid`. Pure. */
export function roomSummaryOf(
  row: RoomRow,
  ctx: { uid: string, readAt: string | null | undefined, role: ChatRoomRole | null, onlineCount: number, notifyLevel?: ChatRoomNotifyLevel }
): ChatRoomSummary {
  const kind = row.kind as ChatRoomKind
  const mine = row.last_message_sender_id === ctx.uid
  const cursor = kind === 'main' ? null : ctx.readAt
  return {
    id: row.id,
    kind,
    title: row.title,
    description: row.description,
    creatorId: row.creator_id,
    memberCount: row.member_count,
    coverUrl: row.cover_url,
    coverKind: row.cover_kind as 'image' | 'video' | null,
    messageCount: row.message_count,
    assetCount: row.asset_count,
    onlineCount: ctx.onlineCount,
    createdAt: row.created_at,
    lastMessageAt: row.last_message_at,
    lastMessagePreview: row.last_message_preview,
    lastMessageMine: mine,
    unread: kind !== 'main'
      && !mine
      && !!row.last_message_preview
      && (!cursor || Date.parse(row.last_message_at) > Date.parse(cursor)),
    liveStartedAt: liveStartedAtOf(row),
    liveSessionId: liveSessionIdOf(row),
    viewerRole: kind === 'main' ? null : ctx.role,
    slowModeSeconds: slowModeOf(row),
    notifyLevel: ctx.notifyLevel ?? 'all',
    category: typeof (row as { category?: unknown }).category === 'string' ? (row as { category: string }).category : null,
    nextLiveAt: typeof (row as { next_live_at?: unknown }).next_live_at === 'string' ? (row as { next_live_at: string }).next_live_at : null,
    nextLiveScheduleId: typeof (row as { next_live_schedule_id?: unknown }).next_live_schedule_id === 'string'
      ? (row as { next_live_schedule_id: string }).next_live_schedule_id
      : null,
    screenSessionId: typeof (row as { screen_session_id?: unknown }).screen_session_id === 'string'
      ? (row as { screen_session_id: string }).screen_session_id
      : null
  }
}

/** Main first, then rooms that are live right now, then the most recent activity. */
export function compareRooms(
  a: Pick<ChatRoomSummary, 'kind' | 'liveStartedAt' | 'lastMessageAt'>,
  b: Pick<ChatRoomSummary, 'kind' | 'liveStartedAt' | 'lastMessageAt'>
): number {
  if (a.kind === 'main' && b.kind !== 'main') return -1
  if (b.kind === 'main' && a.kind !== 'main') return 1
  if (!!a.liveStartedAt !== !!b.liveStartedAt) return a.liveStartedAt ? -1 : 1
  return Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt)
}

export function useChatRooms() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  async function load(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { rooms.value = []; return }
    loading.value = true
    try {
      const { data: memberships } = await supabase
        .from('chat_room_members')
        // `*`: notify_level (0209) may not exist yet.
        .select('*')
        .eq('profile_id', uid)
      readAtById.clear()
      roleById.clear()
      notifyById.clear()
      for (const m of memberships ?? []) {
        readAtById.set(m.room_id, m.last_read_at)
        notifyById.set(m.room_id, notifyLevelOf((m as { notify_level?: unknown }).notify_level))
        const role = roleOf(m.role)
        if (role) roleById.set(m.room_id, role)
      }
      const memberRoomIds = [...readAtById.keys()]

      // RLS already scopes this to rooms the viewer may see (Main + public +
      // their own private rooms) — the id.in() filter narrows it further to
      // "mine", since a signed-in viewer can also browse OTHER public rooms
      // via the directory without them showing up in this list.
      const filter = memberRoomIds.length
        ? `kind.eq.main,id.in.(${memberRoomIds.join(',')})`
        : 'kind.eq.main'
      const { data: rowsData } = await supabase
        .from('chat_rooms')
        // `*`, not a column list: the live columns (0205) may reach a deploy before the
        // migration does, and naming a missing column fails the whole list.
        .select('*')
        .or(filter)
        .order('last_message_at', { ascending: false })
        .limit(100)

      const onlineCounts = await fetchOnlineCounts(supabase, (rowsData ?? []).map((r) => r.id))

      rooms.value = (rowsData ?? [])
        .map((row) => roomSummaryOf(row, {
          uid,
          readAt: readAtById.get(row.id),
          role: roleById.get(row.id) ?? null,
          onlineCount: onlineCounts.get(row.id) ?? 0,
          notifyLevel: notifyById.get(row.id)
        }))
        .sort(compareRooms)
    } finally {
      loading.value = false
    }
    // The realtime filter names the listed rooms; follow the list when it changes.
    if (realtimeWanted && listedIds() !== subscribedIds) subscribe()
  }

  function listedIds(): string {
    return rooms.value.map((r) => r.id).join(',')
  }

  /** A listed room changed (a message, a cover, going live): apply the new row in place. */
  function patchRoom(row: Partial<RoomRow> | null | undefined): void {
    const uid = auth.userId.value
    if (!uid || !row?.id) return
    const current = rooms.value.find((r) => r.id === row.id)
    if (!current || typeof row.kind !== 'string') return
    const next = roomSummaryOf(row as RoomRow, {
      uid,
      readAt: readAtById.get(row.id),
      role: roleById.get(row.id) ?? null,
      onlineCount: current.onlineCount,
      notifyLevel: notifyById.get(row.id)
    })
    rooms.value = rooms.value.map((r) => (r.id === next.id ? next : r)).sort(compareRooms)
  }

  /** The viewer's own membership row changed (read cursor, role): re-derive that room. */
  function patchMembership(row: { room_id?: string, last_read_at?: string | null, role?: string, notify_level?: string } | null | undefined): void {
    const uid = auth.userId.value
    if (!uid || !row?.room_id) return
    readAtById.set(row.room_id, row.last_read_at ?? null)
    const role = roleOf(row.role)
    if (role) roleById.set(row.room_id, role)
    if (row.notify_level) notifyById.set(row.room_id, notifyLevelOf(row.notify_level))
    rooms.value = rooms.value.map((r) => {
      if (r.id !== row.room_id) return r
      const unread = r.kind !== 'main' && !r.lastMessageMine && !!r.lastMessagePreview
        && (!row.last_read_at || Date.parse(r.lastMessageAt) > Date.parse(row.last_read_at))
      return { ...r, unread, viewerRole: role ?? r.viewerRole, notifyLevel: notifyById.get(r.id) ?? r.notifyLevel }
    })
  }

  /** Create a public or private room, with an optional cover image/video
   *  already uploaded (see useChatMediaUpload.uploadRoomCover — the file has
   *  to land in Storage before the room exists, since create_chat_room takes
   *  the resulting URL rather than a file). Returns an i18n error code on
   *  failure. */
  async function createRoom(
    kind: 'public' | 'private',
    title: string,
    description: string,
    memberIds: string[] = [],
    cover: { url: string, kind: 'image' | 'video' } | null = null,
    category: string | null = null
  ): Promise<{ roomId?: string, error?: string }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    const { data, error } = await supabase.rpc('create_chat_room', {
      p_kind: kind,
      p_title: title,
      p_description: description.trim() || null,
      p_member_ids: memberIds,
      p_cover_url: cover?.url ?? null,
      p_cover_kind: cover?.kind ?? null,
      // Only when picked: before 0210 the function has no such parameter.
      ...(category ? { p_category: category } : {})
    })
    if (error || !data) {
      const message = error?.message ?? ''
      if (message.includes('not_a_friend')) return { error: 'notAFriend' }
      if (message.includes('too_many_members')) return { error: 'tooManyMembers' }
      if (message.includes('invalid_cover')) return { error: 'invalidCover' }
      if (message.includes('invalid_kind')) return { error: 'invalidKind' }
      if (message.includes('rate_limited')) return { error: 'rateLimited' }
      return { error: 'failed' }
    }
    await load()
    return { roomId: data }
  }

  /** Join a public room from the directory. Returns an i18n error code on failure. */
  async function joinRoom(roomId: string): Promise<{ error?: string }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    const { error } = await supabase.rpc('join_public_room', { p_room: roomId })
    if (error) {
      const message = error.message ?? ''
      if (message.includes('not_a_public_room')) return { error: 'notAPublicRoom' }
      if (message.includes('banned')) return { error: 'banned' }
      if (message.includes('room_not_found')) return { error: 'roomNotFound' }
      if (message.includes('rate_limited')) return { error: 'rateLimited' }
      return { error: 'failed' }
    }
    await load()
    return {}
  }

  /** Leave a public/private room (self-delete, RLS-gated — Main can't be left). */
  async function leaveRoom(roomId: string): Promise<void> {
    const uid = auth.userId.value
    if (!uid) return
    await supabase.from('chat_room_members').delete().eq('room_id', roomId).eq('profile_id', uid)
    rooms.value = rooms.value.filter((r) => r.id !== roomId)
  }

  /** Owner-only: delete a public/private room outright (RLS excludes Main). */
  async function deleteRoom(roomId: string): Promise<void> {
    await supabase.from('chat_rooms').delete().eq('id', roomId)
    rooms.value = rooms.value.filter((r) => r.id !== roomId)
  }

  /** Owner-only: give a room its picture or video (0123 grants the two columns; RLS
   *  limits the row to its creator). The card shows it at once. */
  async function setRoomCover(roomId: string, cover: { url: string, kind: 'image' | 'video' }): Promise<{ error?: string }> {
    const { error } = await supabase
      .from('chat_rooms')
      .update({ cover_url: cover.url, cover_kind: cover.kind })
      .eq('id', roomId)
    if (error) return { error: 'failed' }
    const room = rooms.value.find((r) => r.id === roomId)
    if (room) {
      room.coverUrl = cover.url
      room.coverKind = cover.kind
    }
    return {}
  }

  /** Advance the viewer's read cursor for a room. No-op for Main (no cursor). */
  async function markRead(roomId: string): Promise<void> {
    const uid = auth.userId.value
    if (!uid) return
    const room = rooms.value.find((r) => r.id === roomId)
    if (room) room.unread = false
    if (room?.kind === 'main') return
    await supabase
      .from('chat_room_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('room_id', roomId)
      .eq('profile_id', uid)
  }

  /** The owner sets what the room is about (0210; null clears it). */
  async function setRoomCategory(roomId: string, category: string | null): Promise<{ error?: string }> {
    const { error } = await supabase.from('chat_rooms').update({ category } as never).eq('id', roomId)
    if (error) return { error: 'failed' }
    rooms.value = rooms.value.map((r) => (r.id === roomId ? { ...r, category } : r))
    return {}
  }

  /** What a room may notify the viewer about. Returns an i18n error code on failure. */
  async function setNotifyLevel(roomId: string, level: ChatRoomNotifyLevel): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const { error } = await supabase
      .from('chat_room_members')
      .update({ notify_level: level } as never)
      .eq('room_id', roomId)
      .eq('profile_id', uid)
    if (error) return { error: 'failed' }
    notifyById.set(roomId, level)
    rooms.value = rooms.value.map((r) => (r.id === roomId ? { ...r, notifyLevel: level } : r))
    return {}
  }

  function closeChannel(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    subscribedIds = ''
  }

  function stopRealtime(): void {
    realtimeWanted = false
    closeChannel()
  }

  function subscribe(): void {
    const uid = auth.userId.value
    if (!uid) return
    closeChannel()
    subscribedIds = listedIds()
    // Two tables drive this list:
    //   - chat_rooms, filtered to the LISTED rooms (activity/preview bumps, covers, live),
    //     patched in place; a delete only carries the id, so it can't be filtered;
    //   - the viewer's OWN chat_room_members rows: a join or leave reloads the list, a read
    //     cursor or role change patches it. (Deletes can't be filtered either; their old
    //     row is the primary key, which names the profile.)
    let next = supabase.channel(`chat-rooms-${++channelSeq}`)
    if (subscribedIds) {
      next = next.on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'chat_rooms', filter: `id=in.(${subscribedIds})` },
        (payload) => patchRoom(payload.new as Partial<RoomRow>)
      )
    }
    channel = next
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_rooms' }, (payload) => {
        const id = (payload.old as { id?: string } | null)?.id
        if (id && rooms.value.some((r) => r.id === id)) rooms.value = rooms.value.filter((r) => r.id !== id)
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_room_members', filter: `profile_id=eq.${uid}` }, () => { void load() })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_room_members', filter: `profile_id=eq.${uid}` }, (payload) => {
        patchMembership(payload.new as { room_id?: string, last_read_at?: string | null, role?: string, notify_level?: string })
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_room_members' }, (payload) => {
        if ((payload.old as { profile_id?: string } | null)?.profile_id === uid) void load()
      })
      .subscribe()
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    if (!auth.userId.value) return
    realtimeWanted = true
    subscribe()
  }

  return {
    rooms,
    loading,
    unreadRoomCount,
    load,
    createRoom,
    joinRoom,
    leaveRoom,
    deleteRoom,
    setRoomCover,
    markRead,
    setNotifyLevel,
    setRoomCategory,
    startRealtime,
    stopRealtime
  }
}
