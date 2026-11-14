// Private-room roster management: add (from the caller's own mutual friends,
// via add_private_room_member), remove (owner-only) and leave (self). This is
// the genuinely new membership-management surface dm_groups never had to
// build, since a DM group is closed at creation. Public-room "join" lives in
// useChatRooms, not here.

import { ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommentAuthor } from '~/types/profileFeed'

export interface ChatRoomMember {
  profileId: string
  role: 'owner' | 'moderator' | 'member'
  joinedAt: string
  profile: CommentAuthor | null
}

export function useChatRoomMembers(roomId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const members = ref<ChatRoomMember[]>([])
  const loading = ref(false)

  async function load(): Promise<void> {
    loading.value = true
    try {
      const { data } = await supabase
        .from('chat_room_members')
        .select('profile_id, role, joined_at')
        .eq('room_id', roomId)
        .order('joined_at', { ascending: true })
        // Public rooms can be big; the panel shows (and searches) the first 500.
        .limit(500)
      const rows = data ?? []
      const ids = rows.map((r) => r.profile_id)
      const profiles = new Map<string, CommentAuthor>()
      if (ids.length) {
        const { data: profileRows } = await supabase
          .from('profiles')
          .select('id, username, display_name, avatar_url')
          .in('id', ids)
        for (const p of profileRows ?? []) {
          profiles.set(p.id, { username: p.username, display_name: p.display_name, avatar_url: p.avatar_url })
        }
      }
      members.value = rows.map((row) => ({
        profileId: row.profile_id,
        role: row.role as ChatRoomMember['role'],
        joinedAt: row.joined_at,
        profile: profiles.get(row.profile_id) ?? null
      }))
    } finally {
      loading.value = false
    }
  }

  /** Add a mutual friend of the caller. Returns an i18n error code on failure. */
  async function addMember(profileId: string): Promise<{ error?: string }> {
    const { error } = await supabase.rpc('add_private_room_member', { p_room: roomId, p_profile: profileId })
    if (error) {
      const message = error.message ?? ''
      if (message.includes('not_a_friend')) return { error: 'notAFriend' }
      if (message.includes('too_many_members')) return { error: 'tooManyMembers' }
      if (message.includes('not_a_member')) return { error: 'notAMember' }
      if (message.includes('not_a_private_room')) return { error: 'notAPrivateRoom' }
      if (message.includes('rate_limited')) return { error: 'rateLimited' }
      return { error: 'failed' }
    }
    await load()
    return {}
  }

  /** Owner-only: remove another member (RLS enforces the owner check). */
  async function removeMember(profileId: string): Promise<void> {
    await supabase.from('chat_room_members').delete().eq('room_id', roomId).eq('profile_id', profileId)
    members.value = members.value.filter((m) => m.profileId !== profileId)
  }

  async function leave(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) return
    await removeMember(uid)
  }

  return { members, loading, load, addMember, removeMember, leave }
}
