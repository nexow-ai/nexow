// Shared "who's active in these rooms right now" lookup for room cards, used
// by both useChatRooms (my rooms list) and useChatRoomDirectory (public
// browse) so both read the same online-count contract off chat_room_presence
// (see 0123_chat_room_media_and_stats.sql). One batched query per page load,
// not one presence channel per card — a card list scales to any number of
// rooms this way, at the cost of "active in the last 2 minutes" rather than
// a live socket count.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

const ONLINE_WINDOW_MS = 2 * 60_000

export async function fetchOnlineCounts(
  supabase: SupabaseClient<Database>,
  roomIds: string[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (!roomIds.length) return counts
  const cutoff = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString()
  const { data } = await supabase
    .from('chat_room_presence')
    .select('room_id')
    .in('room_id', roomIds)
    .gt('last_active_at', cutoff)
  for (const row of data ?? []) {
    counts.set(row.room_id, (counts.get(row.room_id) ?? 0) + 1)
  }
  return counts
}
