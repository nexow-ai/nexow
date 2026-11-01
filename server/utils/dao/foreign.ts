// Proposals created OUTSIDE Nexow.
//
// The governance program is public: any member holding enough NXREP can create a
// proposal on the Treasury governance straight from the Realms UI or a script —
// say, a USDC transfer to themselves — and it never touches Nexow's database. The
// mirror only reads proposals it knows, so without this check the council would
// never hear of it, and once it passed anyone could execute it on chain.
//
// Detection is cheap and runs every sync: each governance's `activeProposalCount`
// (proposals currently in Voting) is compared with the proposals Nexow tracks as
// live. Only when the chain has MORE does the sync pay for a getProgramAccounts scan
// (Proposal accounts of that governance), and every unknown proposal still open is
// recorded as a `tampered` row — which is what notifies the council (0179 trigger)
// and puts the proposal, with a working veto button, in front of them.

import { PublicKey } from '@solana/web3.js'
import type { MirrorContext } from './mirror'
import { decodeGovernance, getAccounts, getProgramAccounts, type RawAccount } from './chain'
import { Governance, GovernanceAccountType, Proposal, TokenOwnerRecord } from './sdk'
import type { Db } from './db'
import { base58Encode } from '../../../app/marketplace/base58'
import { REALMS_STATE, votingWindows } from '../../../app/dao/states'

export interface ChainProposalSummary {
  pubkey: string
  state: number
}

/** The open on-chain proposals Nexow does not know about. Pure. */
export function foreignProposals(onChain: ChainProposalSummary[], known: Set<string>): ChainProposalSummary[] {
  const open = new Set<number>([REALMS_STATE.Draft, REALMS_STATE.SigningOff, REALMS_STATE.Voting, REALMS_STATE.Succeeded])
  return onChain.filter(p => open.has(p.state) && !known.has(p.pubkey))
}

export interface ForeignReport {
  governance: 'treasury' | 'bounty'
  activeOnChain: number
  trackedLive: number
  recorded: string[]
  scanFailed?: string
}

interface DecodedForeign {
  state: number
  name: string
  descriptionLink: string
  tokenOwnerRecord: PublicKey
  votingAt: { toString(): string } | null
}

const PROPOSAL_ACCOUNT_TYPE = base58Encode(Uint8Array.of(GovernanceAccountType.ProposalV2))

export async function detectForeignProposals(db: Db, ctx: MirrorContext): Promise<ForeignReport[]> {
  const reports: ForeignReport[] = []
  for (const g of [
    { key: 'treasury' as const, pk: ctx.keys.treasuryGovernance },
    { key: 'bounty' as const, pk: ctx.keys.bountyGovernance }
  ]) {
    const [rawGov] = await getAccounts(ctx.settings.solana, [g.pk.toBase58()])
    if (!rawGov) continue
    const gov = decodeGovernance<{ activeProposalCount: { toString(): string }; config: { baseVotingTime: number; votingCoolOffTime: number } }>(Governance, rawGov, ctx.settings.programId)
    const activeOnChain = Number(gov.activeProposalCount.toString())
    const { count } = await db
      .from('dao_proposals')
      .select('id', { count: 'exact', head: true })
      .eq('governance', g.key)
      // Only rows that can still be in Voting on chain: a long-finished flagged row
      // counted here would MASK a new outside proposal.
      .or(`state.in.(voting,cooloff),and(state.eq.tampered,cooloff_ends_at.gt.${new Date().toISOString()})`)
    const report: ForeignReport = { governance: g.key, activeOnChain, trackedLive: count ?? 0, recorded: [] }
    reports.push(report)
    if (activeOnChain <= (count ?? 0)) continue

    let accounts: RawAccount[]
    try {
      accounts = await getProgramAccounts(ctx.settings.solana, ctx.settings.programId, [
        { offset: 0, bytes: PROPOSAL_ACCOUNT_TYPE },
        { offset: 1, bytes: g.pk.toBase58() }
      ])
    } catch (err) {
      // A refused scan is NOT "nothing there": say so loudly; the next sync retries.
      report.scanFailed = String((err as Error).message ?? err).slice(0, 200)
      console.error('[dao] chain has proposals Nexow does not track, and the scan failed — use an RPC that allows getProgramAccounts', report)
      continue
    }

    const decoded = new Map<string, DecodedForeign>()
    for (const raw of accounts) {
      try {
        decoded.set(raw.pubkey, decodeGovernance<DecodedForeign>(Proposal, raw, ctx.settings.programId))
      } catch {
        // Not a proposal (the filters should prevent this) — ignore.
      }
    }
    const { data: knownRows } = await db.from('dao_proposals').select('onchain_pubkey').in('onchain_pubkey', [...decoded.keys()])
    const known = new Set((knownRows ?? []).map(r => r.onchain_pubkey))
    const unknown = foreignProposals([...decoded].map(([pubkey, p]) => ({ pubkey, state: p.state })), known)

    for (const { pubkey } of unknown) {
      const p = decoded.get(pubkey)!
      const [rawTor] = await getAccounts(ctx.settings.solana, [p.tokenOwnerRecord.toBase58()])
      const owner = rawTor
        ? decodeGovernance<{ governingTokenOwner: PublicKey }>(TokenOwnerRecord, rawTor, ctx.settings.programId).governingTokenOwner.toBase58()
        : pubkey
      const votingAt = p.votingAt ? Number(p.votingAt.toString()) : null
      const windows = votingWindows({ votingAt, baseVotingTime: gov.config.baseVotingTime, votingCoolOffTime: gov.config.votingCoolOffTime })
      const iso = (sec: number | null) => (sec == null ? null : new Date(sec * 1000).toISOString())
      const name = (p.name || '').replace(/\s+/g, ' ').trim()
      const { data: inserted, error } = await db.from('dao_proposals').insert({
        kind: 'roadmap',
        governance: g.key,
        author_id: null,
        author_wallet: owner,
        title: `Outside Nexow: ${name || 'untitled'}`.slice(0, 120),
        body: `Created directly on chain, not through Nexow. Its description link: ${p.descriptionLink}`.slice(0, 8000),
        payload: { kind: 'roadmap', area: 'governance' },
        payload_hash: '0'.repeat(64),
        description_link: (p.descriptionLink || '-').slice(0, 400),
        // The real seed is unknown; the proposal's own address is unique and valid.
        proposal_seed: pubkey,
        onchain_pubkey: pubkey,
        token_owner_record: p.tokenOwnerRecord.toBase58(),
        state: 'submitting',
        voting_at: iso(votingAt),
        voting_ends_at: iso(windows.votingEndsAt),
        cooloff_ends_at: iso(windows.cooloffEndsAt)
      }).select('id').single()
      if (error || !inserted) {
        console.error('[dao] could not record a foreign proposal', pubkey, error)
        continue
      }
      // A state CHANGE is what the 0179 trigger turns into council alerts.
      await db.from('dao_proposals').update({ state: 'tampered', tampered_reason: 'created_outside_nexow' }).eq('id', inserted.id)
      report.recorded.push(pubkey)
      console.error('[dao] proposal created outside Nexow — council alerted', g.key, pubkey)
    }
  }
  return reports
}
