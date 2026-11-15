import type { Database } from '~/types/database.types'

export interface MutualPerson { id: string; username: string | null; display_name: string | null; avatar_url: string | null }
export interface MutualConnections { friends: MutualPerson[]; friendsCount: number; followedBy: MutualPerson[]; followedByCount: number }
function people(raw: unknown): MutualPerson[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((p): p is MutualPerson => !!p && typeof p === 'object' && typeof p.id === 'string').slice(0, 3)
}

export function useMutualConnections() {
  const auth = useAuth()
  const db = useSupabaseClient<Database>()
  const connections = shallowRef<Record<string, MutualConnections>>({})
  let epoch = 0
  watch(() => auth.userId?.value, () => { epoch++; connections.value = {} })
  async function load(ids: string[]) {
    const owner = auth.userId?.value
    const current = ++epoch
    connections.value = {}
    const unique = [...new Set(ids)].filter(id => id !== owner).slice(0, 24)
    if (!owner || !unique.length) return
    try {
      const { data, error } = await db.rpc('mutual_profile_connections', { p_profiles: unique })
      if (current !== epoch || owner !== auth.userId?.value || error) return
      connections.value = Object.fromEntries((data ?? []).map(row => [row.profile_id, {
        friends: people(row.friends), friendsCount: row.friends_count,
        followedBy: people(row.followed_by), followedByCount: row.followed_by_count
      }]))
    } catch { /* Social context is supplementary; never retain another account's result. */ }
  }
  return { connections, load }
}
