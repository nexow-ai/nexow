import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { PublicRoomSnapshot } from '~/types/chatRoom'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ONLINE_WINDOW_MS = 2 * 60_000

export default defineEventHandler(async (event): Promise<PublicRoomSnapshot> => {
  const id = String(getRouterParam(event, 'id') ?? '').trim().toLowerCase()
  if (!UUID_RE.test(id)) {
    throw createError({ statusCode: 404, statusMessage: 'Room not found' })
  }

  const client = serverSupabaseServiceRole<Database>(event)
  // Service role bypasses RLS: this anonymous snapshot must only ever serve
  // main/public rooms. A private room's existence and title are membership-
  // gated even for signed-in viewers (0121's own chat_rooms RLS) — re-serving
  // one here would be a real leak, not just a shortcut. The page retries a
  // private/unknown id through the viewer's own RLS-scoped session instead
  // (client-side), so a legitimate member's link still resolves.
  const { data: room, error: roomError } = await client
    .from('chat_rooms')
    .select('id, kind, title, description, cover_url, cover_kind, member_count, message_count, asset_count, created_at, creator_id')
    .eq('id', id)
    .in('kind', ['main', 'public'])
    .maybeSingle()

  if (roomError) {
    console.error('[nexow] public room lookup failed', roomError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load room' })
  }
  if (!room) return { room: null, creator: null }

  let creator: PublicRoomSnapshot['creator'] = null
  if (room.creator_id) {
    const { data } = await client
      .from('profiles')
      .select('username, display_name, avatar_url')
      .eq('id', room.creator_id)
      .maybeSingle()
    creator = data ?? null
  }

  const cutoff = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString()
  const { count: onlineCount } = await client
    .from('chat_room_presence')
    .select('profile_id', { count: 'exact', head: true })
    .eq('room_id', room.id)
    .gt('last_active_at', cutoff)

  return {
    room: {
      id: room.id,
      kind: room.kind as 'main' | 'public',
      title: room.title,
      description: room.description,
      coverUrl: room.cover_url,
      coverKind: room.cover_kind as 'image' | 'video' | null,
      memberCount: room.member_count,
      messageCount: room.message_count,
      assetCount: room.asset_count,
      onlineCount: onlineCount ?? 0,
      createdAt: room.created_at
    },
    creator
  }
})
