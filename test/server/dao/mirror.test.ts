// @vitest-environment node
//
// The mirror's tamper check: before any off-chain effect, the on-chain proposal
// must byte-match what Nexow committed — name, link, content hash and every
// instruction of its transaction.

import { describe, expect, it } from 'vitest'
import { Keypair, PublicKey } from '@solana/web3.js'
import { payloadInstructions, treasuryAddresses, type DaoKeys } from '../../../server/utils/dao/build'
import { checkProposal, type DecodedProposal, type MirrorContext } from '../../../server/utils/dao/mirror'
import { createInstructionData } from '../../../server/utils/dao/sdk'
import type { DaoSettings } from '../../../server/utils/dao/settings'
import type { DaoProposalRow } from '../../../server/utils/dao/db'
import { proposalDescriptionLink, proposalHash, type DaoGrantPayload } from '~/dao/payload'
import { REALMS_STATE } from '~/dao/states'

const PROGRAM = 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw'
const keys: DaoKeys = {
  programId: new PublicKey(PROGRAM),
  realm: Keypair.generate().publicKey,
  communityMint: Keypair.generate().publicKey,
  councilMint: Keypair.generate().publicKey,
  treasuryGovernance: Keypair.generate().publicKey,
  bountyGovernance: Keypair.generate().publicKey,
  usdcMint: Keypair.generate().publicKey
}
const RECIPIENT = Keypair.generate().publicKey.toBase58()
const TOR = Keypair.generate().publicKey
const timing = { baseVotingTime: 100, votingCoolOffTime: 50 }
const bn = (n: number) => ({ toString: () => String(n) })

async function fixture() {
  const ctx: MirrorContext = {
    settings: { programId: PROGRAM } as DaoSettings,
    keys,
    treasury: await treasuryAddresses(keys),
    timings: new Map()
  }
  const payload: DaoGrantPayload = { kind: 'grant', recipientWallet: RECIPIENT, recipientUserId: null, usdcCents: 500, credits: 0 }
  const content = { kind: 'grant' as const, title: 'Fund the docs', body: 'Why', payload }
  const hash = await proposalHash(content)
  const link = proposalDescriptionLink('https://x.nexow.ai', 'id-1', hash)
  const row = {
    id: 'id-1', kind: 'grant', governance: 'treasury', title: content.title, body: content.body,
    payload, payload_hash: hash, description_link: link, token_owner_record: TOR.toBase58(), state: 'voting'
  } as unknown as DaoProposalRow
  const proposal: DecodedProposal = {
    governance: keys.treasuryGovernance,
    governingTokenMint: keys.communityMint,
    state: REALMS_STATE.Voting,
    tokenOwnerRecord: TOR,
    name: content.title,
    descriptionLink: link,
    options: [{ label: 'Approve', voteWeight: bn(4), instructionsCount: 1, instructionsExecutedCount: 0 }],
    denyVoteWeight: bn(1),
    vetoVoteWeight: bn(0),
    votingAt: bn(1000)
  }
  const onChain = payloadInstructions({ keys, treasury: ctx.treasury }, payload).map(createInstructionData)
  return { ctx, row, proposal, onChain }
}

describe('checkProposal', () => {
  it('mirrors an untouched proposal: state, tallies, windows', async () => {
    const { ctx, row, proposal, onChain } = await fixture()
    const result = await checkProposal(ctx, row, proposal, onChain, timing, 1050)
    expect(result.tamperedReason).toBeNull()
    expect(result.state).toBe('voting')
    expect(result.tallies).toEqual({ yes: 4n, no: 1n, veto: 0n })
    expect(result.cooloffEndsAt).toBe(1150)
    expect(result.needsExecute).toBe(false)
  })

  it('wants the transaction executed once it Succeeded', async () => {
    const { ctx, row, proposal, onChain } = await fixture()
    const result = await checkProposal(ctx, row, { ...proposal, state: REALMS_STATE.Succeeded }, onChain, timing)
    expect(result.state).toBe('succeeded')
    expect(result.needsExecute).toBe(true)
    expect(result.executeInstructions).toHaveLength(2)
  })

  it('flags a renamed proposal', async () => {
    const { ctx, row, proposal, onChain } = await fixture()
    expect((await checkProposal(ctx, row, { ...proposal, name: 'Something else' }, onChain, timing)).tamperedReason).toBe('name')
  })

  it('flags a database edit of the committed content', async () => {
    const { ctx, row, proposal, onChain } = await fixture()
    const edited = { ...row, body: 'Edited after the vote' }
    const result = await checkProposal(ctx, edited, proposal, onChain, timing)
    expect(result.state).toBe('tampered')
    expect(result.tamperedReason).toBe('content_hash')
  })

  it('flags a swapped recipient in the on-chain transaction', async () => {
    const { ctx, row, proposal } = await fixture()
    const attacker = Keypair.generate().publicKey.toBase58()
    const forged = payloadInstructions({ keys, treasury: ctx.treasury }, { kind: 'grant', recipientWallet: attacker, recipientUserId: null, usdcCents: 500, credits: 0 })
      .map(createInstructionData)
    const result = await checkProposal(ctx, row, proposal, forged, timing)
    expect(result.tamperedReason).toBe('instructions')
    expect(result.needsExecute).toBe(false)
  })

  it('flags an extra inserted transaction', async () => {
    const { ctx, row, proposal, onChain } = await fixture()
    const result = await checkProposal(ctx, row, { ...proposal, options: [{ ...proposal.options[0]!, instructionsCount: 2 }] }, onChain, timing)
    expect(result.tamperedReason).toBe('instruction_count')
  })

  it('does not judge instructions while the proposal is still a draft (mid-submit)', async () => {
    const { ctx, row, proposal } = await fixture()
    const result = await checkProposal(ctx, row, { ...proposal, state: REALMS_STATE.Draft, options: [{ ...proposal.options[0]!, instructionsCount: 0 }] }, null, timing)
    expect(result.tamperedReason).toBeNull()
    expect(result.state).toBe('submitting')
  })

  it('flags a proposal on the wrong governance', async () => {
    const { ctx, row, proposal, onChain } = await fixture()
    expect((await checkProposal(ctx, row, { ...proposal, governance: keys.bountyGovernance }, onChain, timing)).tamperedReason).toBe('governance')
  })
})
