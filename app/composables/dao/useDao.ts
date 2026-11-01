// The Nexow DAO, client side: config, overview, the ballot list, the caller's
// membership, and the wallet-signed actions (join, leave, contribute).
//
// A module-level singleton like useChatRooms: every DAO surface shares one copy of
// the state and ONE realtime channel. Realtime rows are advisory — any change to
// dao_proposals just triggers a reload through the server API, never a read of the
// event payload (AGENTS.md: payloads truncate).
//
// The chain does the real work; every action here is "ask the server to build it,
// let the wallet sign it, hand it back". Nothing in the browser holds a key.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type {
  DaoConfig,
  DaoErrorCode,
  DaoMembership,
  DaoOverview,
  DaoProposalView
} from '~/dao/types'
import { daoLinkMessage } from '~/dao/messages'
import { PayError, signMessageWithPhantom } from '~/marketplace/solana'

const config = ref<DaoConfig | null>(null)
const overview = ref<DaoOverview | null>(null)
const live = ref<DaoProposalView[]>([])
const closed = ref<DaoProposalView[]>([])
const membership = ref<DaoMembership | null>(null)
const loading = ref(false)
const membershipLoading = ref(false)
const busy = ref<'join' | 'leave' | 'sync' | 'contribute' | null>(null)

let channel: RealtimeChannel | null = null
let channelSeq = 0
let reloadTimer: ReturnType<typeof setTimeout> | null = null
let configPromise: Promise<DaoConfig | null> | null = null

/** A machine code out of a $fetch error (server/utils/dao/route.ts → daoError). */
export function daoErrorCode(err: unknown): DaoErrorCode | 'rejected' | 'no_wallet' | 'unknown' {
  if (err instanceof PayError) {
    if (err.code === 'rejected') return 'rejected'
    if (err.code === 'noWallet') return 'no_wallet'
    if (err.code === 'insufficient') return 'insufficient_credits'
    return 'unknown'
  }
  const e = err as { data?: { data?: { code?: string }; statusMessage?: string }; statusMessage?: string }
  const code = e?.data?.data?.code ?? e?.data?.statusMessage ?? e?.statusMessage
  return (typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : 'unknown') as DaoErrorCode
}

/** $fetch without Nitro's route-type inference (it overflows past ~190 routes). */
export function daoFetch<T>(url: string, options?: { method?: 'GET' | 'POST'; body?: unknown; query?: Record<string, string | number> }): Promise<T> {
  return $fetch<unknown>(url, options as never) as Promise<T>
}

export function useDao() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  async function loadConfig(force = false): Promise<DaoConfig | null> {
    if (config.value && !force) return config.value
    if (!configPromise || force) {
      configPromise = daoFetch<DaoConfig>('/api/dao/config')
        .then((value) => {
          config.value = value
          return value
        })
        .catch(() => {
          config.value = null
          return null
        })
        .finally(() => { configPromise = null })
    }
    return configPromise
  }

  const enabled = computed(() => !!config.value?.enabled)

  async function loadOverview(): Promise<void> {
    if (!enabled.value) return
    try {
      overview.value = await daoFetch<DaoOverview>('/api/dao/overview')
    } catch {
      // Keep the last overview; the tab renders without numbers rather than erroring.
    }
  }

  async function loadProposals(): Promise<void> {
    if (!enabled.value) return
    loading.value = true
    try {
      const [l, c] = await Promise.all([
        daoFetch<DaoProposalView[]>('/api/dao/proposals', { query: { filter: 'live' } }),
        daoFetch<DaoProposalView[]>('/api/dao/proposals', { query: { filter: 'closed', limit: 30 } })
      ])
      live.value = l
      closed.value = c
    } catch {
      // Same: stale beats blank.
    } finally {
      loading.value = false
    }
  }

  async function loadMembership(): Promise<void> {
    if (!enabled.value || !auth.isAuthenticated.value) {
      membership.value = null
      return
    }
    membershipLoading.value = true
    try {
      membership.value = await daoFetch<DaoMembership>('/api/dao/me')
    } catch {
      membership.value = null
    } finally {
      membershipLoading.value = false
    }
  }

  async function load(): Promise<void> {
    const cfg = await loadConfig()
    if (!cfg?.enabled) return
    await Promise.all([loadOverview(), loadProposals(), loadMembership()])
  }

  function scheduleReload(): void {
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      reloadTimer = null
      void loadProposals()
      void loadOverview()
    }, 400)
  }

  function startRealtime(): void {
    if (channel || !import.meta.client) return
    channel = supabase
      .channel(`dao-proposals-${++channelSeq}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dao_proposals' }, () => scheduleReload())
      .subscribe()
  }

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  /** Join: connect Phantom, sign the membership message, let the server verify it
   *  and mint the member's reputation weight. Returns an error code or null. */
  async function join(): Promise<string | null> {
    const uid = auth.userId.value
    if (!uid) return 'unknown'
    busy.value = 'join'
    try {
      const wallet = useSolanaWallet()
      const address = await wallet.connect()
      if (!address) return 'rejected'
      const signature = await signMessageWithPhantom(daoLinkMessage(address, uid))
      membership.value = await daoFetch<DaoMembership>('/api/dao/members/link', {
        method: 'POST',
        body: { wallet: address, signature }
      })
      void loadOverview()
      return null
    } catch (err) {
      return daoErrorCode(err)
    } finally {
      busy.value = null
    }
  }

  async function leave(): Promise<string | null> {
    busy.value = 'leave'
    try {
      membership.value = await daoFetch<DaoMembership>('/api/dao/members/unlink', { method: 'POST' })
      void loadOverview()
      return null
    } catch (err) {
      return daoErrorCode(err)
    } finally {
      busy.value = null
    }
  }

  async function syncPower(): Promise<string | null> {
    busy.value = 'sync'
    try {
      membership.value = await daoFetch<DaoMembership>('/api/dao/members/sync', { method: 'POST' })
      return null
    } catch (err) {
      return daoErrorCode(err)
    } finally {
      busy.value = null
    }
  }

  async function contribute(amount: number): Promise<string | null> {
    busy.value = 'contribute'
    try {
      await daoFetch<{ poolBalance: number }>('/api/dao/pool/contribute', {
        method: 'POST',
        body: { amount, key: crypto.randomUUID() }
      })
      await loadOverview()
      return null
    } catch (err) {
      return daoErrorCode(err)
    } finally {
      busy.value = null
    }
  }

  return {
    config: computed(() => config.value),
    overview: computed(() => overview.value),
    live: computed(() => live.value),
    closed: computed(() => closed.value),
    membership: computed(() => membership.value),
    loading: readonly(loading),
    membershipLoading: readonly(membershipLoading),
    busy: readonly(busy),
    enabled,
    load,
    loadConfig,
    loadOverview,
    loadProposals,
    loadMembership,
    startRealtime,
    stopRealtime,
    join,
    leave,
    syncPower,
    contribute
  }
}

/** Test hook: forget the singleton state. */
export function __resetDaoForTests(): void {
  config.value = null
  overview.value = null
  live.value = []
  closed.value = []
  membership.value = null
  loading.value = false
  busy.value = null
  channel = null
  configPromise = null
}
