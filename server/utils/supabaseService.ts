// A service-role Supabase client for contexts with no request event — namely the
// scheduled tick task (server/tasks/components/tick.ts), where the normal
// serverSupabaseServiceRole(event) can't be used. It reads the same runtime config
// the @nuxtjs/supabase module populates (config.supabase.secretKey || serviceKey,
// config.public.supabase.url — see the module's serverSupabaseServiceRole) so it
// picks up NUXT_SUPABASE_SECRET_KEY exactly like the request-scoped helper.
//
// useRuntimeConfig() (no event) works inside Nitro tasks, and is the reliable way
// to read secrets on Cloudflare Workers (process.env isn't populated there).

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

// realtime-js resolves a WebSocket constructor eagerly when the client is
// built, which throws on Node < 22 (no native WebSocket). This client is
// REST-only — tasks never subscribe — so hand it a stub transport that only
// throws if something actually tries to open a realtime connection.
class ServerNoRealtimeTransport {
  constructor() {
    throw new Error('Realtime is not available on the server service-role client')
  }
}

type RealtimeTransport = NonNullable<NonNullable<Parameters<typeof createClient>[2]>['realtime']>['transport']

interface SupabaseServerConfig {
  supabase?: { secretKey?: string; serviceKey?: string }
  public: { supabase?: { url?: string } }
}

/** Build a fresh service-role client (bypasses RLS). Throws if the server key or
 *  URL is missing. Not memoized — a task run is short-lived. */
export function serviceRoleClient(): SupabaseClient<Database> {
  const config = useRuntimeConfig() as unknown as SupabaseServerConfig
  const url = config.public.supabase?.url
  const serverKey = config.supabase?.secretKey || config.supabase?.serviceKey
  if (!url || !serverKey) {
    throw new Error('Missing Supabase server key or URL (set NUXT_SUPABASE_SECRET_KEY)')
  }
  return createClient<Database>(url, serverKey, {
    auth: { detectSessionInUrl: false, persistSession: false, autoRefreshToken: false },
    realtime: { transport: ServerNoRealtimeTransport as unknown as RealtimeTransport }
  })
}
