// One DAO proposal: its detail (tallies, votes, bounty), voting, and keeping it
// fresh while it is on screen.
//
// Freshness has two sources: realtime pings on this proposal's rows, and a refresh
// call that asks the SERVER to sync it from chain (finalize/execute included) —
// dev/stg have no cron, so an open detail view is what moves a closed vote along.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { DaoBountyView, DaoBuiltProposal, DaoBuiltVote, DaoProposalView, DaoVoteView } from '~/dao/types'
import { PayError, signAndSendBase64WithWallet, signTransactionsWithWallet } from '~/marketplace/solana'
import { phantomLinkAddress } from '~/marketplace/phantomLink'
import { activeWallet } from '~/wallet/standard'
import { walletPickerHosted } from '~/composables/wallet/useWalletPicker'
import { daoErrorCode, daoFetch } from './useDao'

/** Sign with the wallet the person PICKED: after a reload that didn't restore it
 *  quietly, ask again rather than fall back to whichever wallet answers first. */
async function ensurePickedWallet(): Promise<void> {
  if (!walletPickerHosted() || activeWallet()) return
  if (!(await useSolanaWallet().connect())) throw new PayError('rejected')
}

/**
 * Cast a vote, from anywhere (a list card or the proposal view). Members'
 * approve/deny is SPONSORED: the wallet signs, the server checks the bytes, adds the
 * fee payer's signature and broadcasts. A council veto (or a vote on a council payout)
 * is paid by the council wallet, which sends it itself.
 *
 * Resolves 'sent' when the vote is on chain, or 'away' when the page is leaving for
 * the Phantom app (a phone with no injected wallet) — the DAO tab finishes it on the
 * load that comes back (useDao().resumeFromLink). Throws on failure.
 */
export async function castDaoVote(proposalId: string, choice: 'approve' | 'deny' | 'veto'): Promise<'sent' | 'away'> {
  const wallet = useSolanaWallet()
  if (wallet.canLink.value) {
    // The phone has to be linked before Phantom will sign anything: that trip comes
    // back connected, and the vote is the next tap.
    const linked = phantomLinkAddress()
    if (!linked) {
      await wallet.linkConnect()
      return 'away'
    }
    const built = await daoFetch<DaoBuiltVote>('/api/dao/votes/build', { method: 'POST', body: { proposalId, choice } })
    // A council veto pays its own fee and is SENT by the wallet; over a deep link that
    // is a different request with a different return. Councils sign at a desk.
    if (!built.sponsored) throw new PayError('noWallet', 'council votes need an injected wallet')
    await wallet.signTransactionViaLink(built.transactions[0]!, { wallet: linked, proposalId, voteId: built.voteId, choice })
    return 'away'
  }
  await ensurePickedWallet()
  const built = await daoFetch<DaoBuiltVote>('/api/dao/votes/build', { method: 'POST', body: { proposalId, choice } })
  if (built.sponsored) {
    const [signed] = await signTransactionsWithWallet(built.transactions)
    await daoFetch<DaoVoteView>('/api/dao/votes/submit', { method: 'POST', body: { voteId: built.voteId, transaction: signed } })
  } else {
    const signature = await signAndSendBase64WithWallet(built.transactions[0]!)
    await daoFetch<DaoVoteView>('/api/dao/votes/confirm', { method: 'POST', body: { voteId: built.voteId, signature } })
  }
  return 'sent'
}

export interface DaoProposalDetail {
  proposal: DaoProposalView
  votes: DaoVoteView[]
  bounty: DaoBountyView | null
  myVote: DaoVoteView | null
}

let channelSeq = 0

export function useDaoProposal(id: Ref<string | null>) {
  const supabase = useSupabaseClient<Database>()
  const detail = ref<DaoProposalDetail | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const voting = ref<'approve' | 'deny' | 'veto' | null>(null)
  let channel: RealtimeChannel | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null

  async function load(): Promise<void> {
    const current = id.value
    if (!current) {
      detail.value = null
      return
    }
    loading.value = !detail.value
    try {
      const next = await daoFetch<DaoProposalDetail>(`/api/dao/proposals/${current}`)
      if (id.value === current) detail.value = next
      error.value = null
    } catch (err) {
      error.value = daoErrorCode(err)
    } finally {
      loading.value = false
    }
  }

  /** Ask the server to sync this proposal from chain, then reload. */
  async function refresh(): Promise<void> {
    const current = id.value
    if (!current) return
    try {
      await daoFetch<DaoProposalView>(`/api/dao/proposals/${current}/refresh`, { method: 'POST' })
    } catch {
      // A refresh that fails (rate limit, RPC hiccup) just leaves the mirror as is.
    }
    await load()
  }

  /** Vote on THIS proposal (castDaoVote) and reload it. Returns an error code, null
   *  when the vote landed, or 'away' when the page is leaving for the Phantom app. */
  async function vote(choice: 'approve' | 'deny' | 'veto'): Promise<string | null> {
    const current = id.value
    if (!current) return 'invalid'
    voting.value = choice
    try {
      if (await castDaoVote(current, choice) === 'away') return 'away'
      await load()
      return null
    } catch (err) {
      return daoErrorCode(err)
    } finally {
      voting.value = null
    }
  }

  function startRealtime(): void {
    stopRealtime()
    const current = id.value
    if (!current || !import.meta.client) return
    channel = supabase
      .channel(`dao-proposal-${current}-${++channelSeq}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dao_proposals', filter: `id=eq.${current}` }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dao_votes', filter: `proposal_id=eq.${current}` }, () => void load())
      .subscribe()
    // While a vote is still moving, nudge the chain mirror along (no cron on dev/stg).
    pollTimer = setInterval(() => {
      const state = detail.value?.proposal.state
      if (state && ['submitting', 'voting', 'cooloff', 'succeeded', 'executing'].includes(state)) void refresh()
    }, 30_000)
  }

  function stopRealtime(): void {
    if (channel) void supabase.removeChannel(channel)
    channel = null
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }

  watch(id, () => {
    detail.value = null
    if (id.value) {
      void refresh()
      startRealtime()
    } else {
      stopRealtime()
    }
  }, { immediate: true })

  onBeforeUnmount(stopRealtime)

  return { detail, loading, error, voting, load, refresh, vote }
}

/**
 * Draft → sign → submit, for a member proposal or a council bounty payout. If the
 * wallet prompt sat open long enough for the blockhash to expire, the draft is
 * rebuilt (same seed and content, fresh blockhash) and signed once more.
 */
export async function submitDaoDraft(built: Pick<DaoBuiltProposal, 'proposalId' | 'transactions'>): Promise<DaoProposalView> {
  await ensurePickedWallet()
  let transactions = built.transactions
  for (let attempt = 0; attempt < 2; attempt++) {
    const signed = await signTransactionsWithWallet(transactions)
    try {
      return await daoFetch<DaoProposalView>(`/api/dao/proposals/${built.proposalId}/submit`, {
        method: 'POST',
        body: { transactions: signed }
      })
    } catch (err) {
      const e = err as { data?: { data?: { detail?: string } } }
      const expired = daoErrorCode(err) === 'submit_failed' && /blockhash|expired|timeout/i.test(e?.data?.data?.detail ?? '')
      if (!expired || attempt > 0) throw err
      const rebuilt = await daoFetch<{ transactions: string[] }>(`/api/dao/proposals/${built.proposalId}/submit`, {
        method: 'POST',
        body: { rebuild: true }
      })
      transactions = rebuilt.transactions
    }
  }
  throw new Error('unreachable')
}
