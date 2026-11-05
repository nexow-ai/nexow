// One group's shared calendar (per-instance, argument groupId): every event,
// kept live while open. A new date goes through create_dm_group_event, which
// also posts its line in the thread; edits, deletes and "I'm in" ride the
// table under RLS (a member changes only their own, 0184).

import { onBeforeUnmount, ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { CommentAuthor } from '~/types/profileFeed'
import {
  draftColumns,
  eventFromRow,
  type GroupEvent,
  type GroupEventDraft,
  type GroupEventRow
} from '~/utils/community/groupEvents'

const COLUMNS =
  'id, group_id, creator_id, title, note, all_day, starts_on, ends_on, starts_at, ends_at, created_at, dm_group_event_attendees(profile_id)'

let channelSeq = 0

export function useDmGroupEvents(groupId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const events = ref<GroupEvent[]>([])
  /** The group's members, for names, faces and colours. */
  const members = ref<(CommentAuthor & { id: string })[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  let channel: RealtimeChannel | null = null
  let debounce: ReturnType<typeof setTimeout> | null = null

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const { data, error: err } = await supabase
        .from('dm_group_events')
        .select(COLUMNS)
        .eq('group_id', groupId)
        .order('starts_on')
        .limit(1000)
      if (err) { error.value = err.message || 'failed'; return }
      events.value = ((data ?? []) as unknown as GroupEventRow[]).map(eventFromRow)
    } finally {
      loading.value = false
    }
  }

  async function loadMembers(): Promise<void> {
    const { data: rows } = await supabase
      .from('dm_group_members')
      .select('profile_id')
      .eq('group_id', groupId)
    const ids = (rows ?? []).map((r) => r.profile_id)
    if (!ids.length) { members.value = []; return }
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', ids)
    members.value = (data ?? []).map((p) => ({
      id: p.id, username: p.username, display_name: p.display_name, avatar_url: p.avatar_url
    }))
  }

  async function create(draft: GroupEventDraft): Promise<{ error?: string }> {
    const c = draftColumns(draft)
    const { error: err } = await supabase.rpc('create_dm_group_event', {
      p_group: groupId,
      p_title: c.title,
      p_starts_on: c.starts_on,
      p_ends_on: c.ends_on,
      p_all_day: c.all_day,
      p_starts_at: c.starts_at,
      p_ends_at: c.ends_at,
      p_note: c.note,
      p_announce: true
    })
    if (err) return { error: err.message || 'failed' }
    await load()
    return {}
  }

  async function update(id: string, draft: GroupEventDraft): Promise<{ error?: string }> {
    const { error: err } = await supabase.from('dm_group_events').update(draftColumns(draft)).eq('id', id)
    if (err) return { error: err.message || 'failed' }
    await load()
    return {}
  }

  async function remove(id: string): Promise<{ error?: string }> {
    const before = events.value
    events.value = before.filter((e) => e.id !== id)
    const { error: err } = await supabase.from('dm_group_events').delete().eq('id', id)
    if (err) {
      events.value = before
      return { error: err.message || 'failed' }
    }
    return {}
  }

  async function toggleAttend(event: GroupEvent): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const going = event.attendees.includes(uid)
    const before = event.attendees
    event.attendees = going ? before.filter((id) => id !== uid) : [...before, uid]
    const { error: err } = going
      ? await supabase.from('dm_group_event_attendees').delete().eq('event_id', event.id).eq('profile_id', uid)
      : await supabase.from('dm_group_event_attendees').insert({ event_id: event.id, profile_id: uid })
    if (err) {
      event.attendees = before
      return { error: err.message || 'failed' }
    }
    return {}
  }

  function stopRealtime(): void {
    if (debounce) clearTimeout(debounce)
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    stopRealtime()
    channel = supabase
      .channel(`dm-group-events-${groupId}-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dm_group_events', filter: `group_id=eq.${groupId}` },
        () => {
          if (debounce) clearTimeout(debounce)
          debounce = setTimeout(() => { void load() }, 300)
        }
      )
      .subscribe()
  }

  onBeforeUnmount(stopRealtime)

  return { events, members, loading, error, load, loadMembers, create, update, remove, toggleAttend, startRealtime, stopRealtime }
}
