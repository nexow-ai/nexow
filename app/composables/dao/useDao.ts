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
  DaoProposalView,
  DaoStats
} from '~/dao/types'
import { daoLinkMessage } from '~/dao/messages'
import { PayError, base58Decode, signMemoProofWithWallet, signMessageWithWallet } from '~/marketplace/solana'
import { phantomLinkAddress } from '~/marketplace/phantomLink'
import { setWalletCluster } from '~/wallet/standard'

const config = ref<DaoConfig | null>(null)
const overview = ref<DaoOverview | null>(null)
const stats = ref<DaoStats | null>(null)
const live = ref<DaoProposalView[]>([])
const closed = ref<DaoProposalView[]>([])
const membership = ref<DaoMembership | null>(null)
const loading = ref(false)
const membershipLoading = ref(false)
const busy = ref<'join' | 'leave' | 'sync' | 'contribute' | null>(null)
/** Where a join is right now, for the step rail: the wallet popup, the signature,
 *  then the server minting the member's votes on chain. */
const joinStep = ref<'connect' | 'sign' | 'mint' | null>(null)
/** A phone came back from Phantom LINKED but not yet signed (trip one of two): the
 *  join card offers the signature as the next tap instead of starting over. */
const linkPending = ref(false)
/** What actually went wrong on the last join, in a sentence — shown under an
 *  "unknown" error so a failure is never just "Something went wrong". */
const joinErrorDetail = ref<string | null>(null)

function describeError(err: unknown): string {
  const e = err as { statusCode?: number; status?: number; data?: { statusMessage?: string; message?: string }; statusMessage?: string; message?: string }
  const status = e?.statusCode ?? e?.status
  const text = e?.data?.statusMessage ?? e?.data?.message ?? e?.statusMessage ?? e?.message ?? String(err)
  return (status ? `${status} · ${text}` : text).slice(0, 180)
}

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
          // Wallets sign for the cluster the DAO runs on (devnet or mainnet).
          if (value?.cluster) setWalletCluster(value.cluster)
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

  /** The charts' numbers (members/votes over time, power by level, outcomes, pool). */
  async function loadStats(): Promise<void> {
    if (!enabled.value) return
    try {
      stats.value = await daoFetch<DaoStats>('/api/dao/stats')
    } catch {
      // Charts keep their last render; a failed read must not blank them.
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
    await Promise.all([loadOverview(), loadProposals(), loadMembership(), loadStats()])
  }

  function scheduleReload(): void {
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      reloadTimer = null
      void loadProposals()
      void loadOverview()
      void loadStats()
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

  async function linkMember(wallet: string, proof: { signature: string } | { transaction: string }): Promise<void> {
    joinStep.value = 'mint'
    membership.value = await daoFetch<DaoMembership>('/api/dao/members/link', {
      method: 'POST',
      body: { wallet, ...proof }
    })
    void loadOverview()
  }

  /**
   * Join, in one tap: connect Phantom, sign the membership message (free — a
   * signature, not a transaction), let the server verify it and mint the member's
   * reputation weight. Returns an error code or null.
   *
   * On a phone with no injected wallet each wallet step is a trip to the Phantom app:
   * the first links (and comes back with `linkPending`), the second signs; the page
   * leaves on both and `resumeFromLink()` finishes on the load that comes back.
   */
  async function join(): Promise<string | null> {
    const uid = auth.userId.value
    if (!uid) return 'unknown'
    const wallet = useSolanaWallet()
    busy.value = 'join'
    joinStep.value = 'connect'
    joinErrorDetail.value = null
    try {
      if (wallet.canLink.value) {
        const linked = phantomLinkAddress()
        if (!linked) {
          await wallet.linkConnect(undefined, 'daoJoin')
          return null
        }
        joinStep.value = 'sign'
        linkPending.value = false
        await wallet.signMessageViaLink(daoLinkMessage(linked, uid), linked, 1, 'daoJoin')
        return null
      }
      const address = await wallet.connect()
      if (!address) {
        // Say WHY: a cancel is a cancel, anything else is a connection that failed —
        // reporting every failure as "rejected" made a broken join look like nothing.
        const why = !wallet.installed.value ? 'no_wallet' : wallet.error.value === 'rejected' ? 'rejected' : 'wallet_connect_failed'
        console.warn('[dao] join: wallet did not connect', why, wallet.error.value)
        return why
      }
      joinStep.value = 'sign'
      const message = daoLinkMessage(address, uid)
      let proof: { signature: string } | { transaction: string }
      try {
        proof = { signature: await signMessageWithWallet(message) }
      } catch (err) {
        // A cancel stays a cancel. Anything else is the wallet failing to sign a plain
        // message (Phantom's "Unexpected error", a Ledger account): prove the wallet
        // with a never-sent memo transaction instead — every wallet can sign one.
        if (!(err instanceof PayError) || err.code === 'rejected') throw err
        console.warn('[dao] join: signMessage failed, proving the wallet with a memo transaction', err.message)
        proof = { transaction: await signMemoProofWithWallet(message, address) }
      }
      await linkMember(address, proof)
      return null
    } catch (err) {
      const code = daoErrorCode(err)
      joinErrorDetail.value = describeError(err)
      console.warn('[dao] join failed', code, joinErrorDetail.value, err)
      return code
    } finally {
      busy.value = null
      joinStep.value = null
    }
  }

  /**
   * Finish whatever a trip to the Phantom app started, on the load that comes back:
   *   * 'continue' — linked, the signature is the next tap (iOS won't open a universal
   *     link without one, so it is not fired automatically);
   *   * 'joined'   — the membership signature came back and the votes were minted;
   *   * 'voted'    — a signed sponsored vote came back and was submitted;
   *   * 'failed' / 'rejected' / 'none'.
   * Votes return the proposal they were cast on, so the tab can reopen it.
   */
  async function resumeFromLink(): Promise<{ outcome: 'none' | 'continue' | 'joined' | 'voted' | 'rejected' | 'failed'; proposalId?: string; code?: string }> {
    const wallet = useSolanaWallet()
    const pending = wallet.linkReturn.value
    if (pending?.action === 'connect' && pending.intent?.resume === 'daoJoin') {
      wallet.linkReturn.value = null
      if (pending.error) return { outcome: pending.error === 'rejected' ? 'rejected' : 'failed' }
      linkPending.value = true
      return { outcome: 'continue' }
    }
    const joined = wallet.takeLinkReturn('daoJoin')
    if (joined) {
      const address = joined.intent?.wallet
      if (joined.error || !joined.signature || !address) return { outcome: joined.error === 'rejected' ? 'rejected' : 'failed' }
      busy.value = 'join'
      try {
        await linkMember(address, { signature: joined.signature })
        return { outcome: 'joined' }
      } catch (err) {
        return { outcome: 'failed', code: daoErrorCode(err) }
      } finally {
        busy.value = null
        joinStep.value = null
      }
    }
    const voted = wallet.takeLinkReturn('daoVote')
    if (voted) {
      const proposalId = voted.intent?.proposalId
      const voteId = voted.intent?.voteId
      if (voted.error || !voted.transaction || !voteId) return { outcome: voted.error === 'rejected' ? 'rejected' : 'failed', proposalId }
      try {
        const bytes = base58Decode(voted.transaction)
        let binary = ''
        for (const b of bytes) binary += String.fromCharCode(b)
        await daoFetch('/api/dao/votes/submit', { method: 'POST', body: { voteId, transaction: btoa(binary) } })
        void loadProposals()
        return { outcome: 'voted', proposalId }
      } catch (err) {
        return { outcome: 'failed', proposalId, code: daoErrorCode(err) }
      }
    }
    return { outcome: 'none' }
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
    stats: computed(() => stats.value),
    live: computed(() => live.value),
    closed: computed(() => closed.value),
    membership: computed(() => membership.value),
    loading: readonly(loading),
    membershipLoading: readonly(membershipLoading),
    busy: readonly(busy),
    joinStep: readonly(joinStep),
    joinErrorDetail: readonly(joinErrorDetail),
    linkPending: readonly(linkPending),
    enabled,
    load,
    loadConfig,
    loadOverview,
    loadStats,
    loadProposals,
    loadMembership,
    startRealtime,
    stopRealtime,
    join,
    resumeFromLink,
    leave,
    syncPower,
    contribute
  }
}

/** Test hook: forget the singleton state. */
export function __resetDaoForTests(): void {
  config.value = null
  overview.value = null
  stats.value = null
  live.value = []
  closed.value = []
  membership.value = null
  loading.value = false
  busy.value = null
  joinStep.value = null
  linkPending.value = false
  channel = null
  configPromise = null
}
