// Community Chat's "my rooms" list: the Main room (always present, pinned
// first, no membership row — see 0121_chat_rooms.sql) plus every public/
// private room the viewer belongs to, newest activity first. Unread mirrors
// useDmGroups' rule (activity past the viewer's own read cursor, not sent by
// them) but only applies to rooms with a membership row — Main has no
// last_read_at to compare against, so it's never flagged unread.
//
// Singleton (module-level refs) like useDmGroups; CommunityPanel drives
// load/start/stop off panel-open + auth.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'
import { fetchOnlineCounts } from '~/utils/community/roomPresence'

export type ChatRoomKind = 'main' | 'public' | 'private'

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
}

const rooms = ref<ChatRoomSummary[]>([])
const loading = ref(false)

let channel: RealtimeChannel | null = null
let channelSeq = 0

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
        .select('room_id, last_read_at')
        .eq('profile_id', uid)
      const readAt = new Map((memberships ?? []).map((m) => [m.room_id, m.last_read_at]))
      const memberRoomIds = [...readAt.keys()]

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
        .map((row) => {
          const kind = row.kind as ChatRoomKind
          const mine = row.last_message_sender_id === uid
          const cursor = kind === 'main' ? null : readAt.get(row.id)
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
            onlineCount: onlineCounts.get(row.id) ?? 0,
            createdAt: row.created_at,
            lastMessageAt: row.last_message_at,
            lastMessagePreview: row.last_message_preview,
            lastMessageMine: mine,
            unread: kind !== 'main'
              && !mine
              && !!row.last_message_preview
              && (!cursor || Date.parse(row.last_message_at) > Date.parse(cursor)),
            liveStartedAt: liveStartedAtOf(row),
            liveSessionId: liveSessionIdOf(row)
          }
        })
        .sort(compareRooms)
    } finally {
      loading.value = false
    }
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
    cover: { url: string, kind: 'image' | 'video' } | null = null
  ): Promise<{ roomId?: string, error?: string }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    const { data, error } = await supabase.rpc('create_chat_room', {
      p_kind: kind,
      p_title: title,
      p_description: description.trim() || null,
      p_member_ids: memberIds,
      p_cover_url: cover?.url ?? null,
      p_cover_kind: cover?.kind ?? null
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

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    if (!auth.userId.value) return
    stopRealtime()
    // Two tables drive this list: chat_rooms (activity/preview bumps) and
    // chat_room_members (someone adds/removes the viewer, or they join a
    // public room from another tab). RLS scopes both per-subscriber.
    channel = supabase
      .channel(`chat-rooms-${++channelSeq}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_rooms' }, () => { void load() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_room_members' }, () => { void load() })
      .subscribe()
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
    startRealtime,
    stopRealtime
  }
}
