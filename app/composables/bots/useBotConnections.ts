// Client store for cloud brokers (Tier-2 stored credentials). Listing + delete go
// through RLS (the owner only ever sees their own rows, and the stored value is
// ciphertext anyway); storing goes through the server route so the raw credentials
// are encrypted server-side. The secret columns are never read back to the client.

import type { Database } from '~/types/database.types'

export interface CloudConnection {
  id: string
  providerId: string
  label: string
  environment: string | null
  accountId: string | null
  createdAt: string
}

export function useBotConnections() {
  const supabase = useSupabaseClient<Database>()
  const user = useSupabaseUser()

  const connections = useState<CloudConnection[]>('bot-connections', () => [])
  const loaded = useState<boolean>('bot-connections-loaded', () => false)

  async function load() {
    if (!user.value) {
      connections.value = []
      loaded.value = true
      return
    }
    const { data } = await supabase
      .from('bot_connections')
      .select('id, provider_id, label, environment, account_id, created_at')
      .order('created_at', { ascending: false })
    if (data) {
      connections.value = data.map((r) => ({
        id: r.id,
        providerId: r.provider_id,
        label: r.label,
        environment: r.environment,
        accountId: r.account_id,
        createdAt: r.created_at
      }))
    }
    loaded.value = true
  }

  /** Send a local connection's credentials to be encrypted + stored for cloud use. */
  async function store(input: {
    providerId: string
    label: string
    environment: string
    accountId?: string
    credentials: Record<string, string>
  }): Promise<void> {
    await $fetch('/api/bots/connections', { method: 'POST', body: input })
    await load()
  }

  async function remove(id: string): Promise<void> {
    const { error } = await supabase.from('bot_connections').delete().eq('id', id)
    if (error) throw new Error(error.message)
    connections.value = connections.value.filter((c) => c.id !== id)
  }

  return { connections, loaded, load, store, remove }
}
