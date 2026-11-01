// @vitest-environment node
//
// The DAO proposal payload: server-side validation (never trust the composer),
// normalisation (extra keys never reach the commitment), and the canonical bytes
// whose sha256 is committed into the on-chain descriptionLink.

import { describe, expect, it } from 'vitest'
import {
  DAO_MAX_FEE_BPS,
  DAO_MAX_USDC_CENTS,
  canonicalJson,
  hashFromDescriptionLink,
  hasOnChainTransactions,
  proposalCredits,
  proposalDescriptionLink,
  proposalHash,
  proposalUsdcCents,
  validateDaoProposal,
  type DaoProposalContent
} from '~/dao/payload'

const WALLET = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const USER = '11111111-2222-4333-8444-555555555555'
const NOW = Date.parse('2026-11-01T12:00:00Z')

function valid(input: unknown): DaoProposalContent {
  const result = validateDaoProposal(input, NOW)
  if (!result.ok) throw new Error(`expected valid, got ${result.error}`)
  return result.content
}

function error(input: unknown): string {
  const result = validateDaoProposal(input, NOW)
  if (result.ok) throw new Error('expected invalid')
  return result.error
}

describe('validateDaoProposal', () => {
  it('normalises a roadmap proposal and drops unknown keys', () => {
    const content = valid({ kind: 'roadmap', title: '  Open   source the runtime ', body: 'Why\r\nbecause', payload: { area: 'widgets', sneaky: 1 }, extra: true })
    expect(content).toEqual({ kind: 'roadmap', title: 'Open source the runtime', body: 'Why\nbecause', payload: { kind: 'roadmap', area: 'widgets' } })
  })

  it('bounds the title and body', () => {
    expect(error({ kind: 'roadmap', title: 'abc', payload: { area: 'product' } })).toBe('title_short')
    expect(error({ kind: 'roadmap', title: 'x'.repeat(121), payload: { area: 'product' } })).toBe('title_long')
    expect(error({ kind: 'roadmap', title: 'Fine title', body: 'x'.repeat(8001), payload: { area: 'product' } })).toBe('body_long')
  })

  it('rejects an unknown kind, including the internal bounty_payout', () => {
    expect(error({ kind: 'mint_tokens', title: 'Give me tokens', payload: {} })).toBe('kind_invalid')
    expect(error({ kind: 'bounty_payout', title: 'Pay me directly', payload: {} })).toBe('kind_invalid')
  })

  it('requires a wallet for USDC grants and an account for credit grants', () => {
    expect(error({ kind: 'grant', title: 'A grant', payload: { usdcCents: 100, credits: 0 } })).toBe('recipient_wallet_invalid')
    expect(error({ kind: 'grant', title: 'A grant', payload: { usdcCents: 0, credits: 10, recipientWallet: WALLET } })).toBe('recipient_user_missing')
    expect(error({ kind: 'grant', title: 'A grant', payload: { usdcCents: 0, credits: 0, recipientWallet: WALLET } })).toBe('amount_zero')
    const content = valid({ kind: 'grant', title: 'A grant', payload: { usdcCents: 2500, credits: 0, recipientWallet: WALLET, recipientUserId: USER.toUpperCase() } })
    expect(content.payload).toEqual({ kind: 'grant', recipientWallet: WALLET, recipientUserId: USER, usdcCents: 2500, credits: 0 })
  })

  it('caps amounts and refuses fractions', () => {
    expect(error({ kind: 'grant', title: 'A grant', payload: { usdcCents: DAO_MAX_USDC_CENTS + 1, recipientWallet: WALLET } })).toBe('usdc_too_large')
    expect(error({ kind: 'grant', title: 'A grant', payload: { usdcCents: 1.5, recipientWallet: WALLET } })).toBe('amount_invalid')
    expect(error({ kind: 'grant', title: 'A grant', payload: { usdcCents: -1, recipientWallet: WALLET } })).toBe('amount_invalid')
  })

  it('requires a future bounty deadline within 180 days', () => {
    expect(error({ kind: 'bounty', title: 'A bounty', payload: { usdcCents: 100, deadline: '2026-10-01' } })).toBe('deadline_invalid')
    expect(error({ kind: 'bounty', title: 'A bounty', payload: { usdcCents: 100, deadline: '2027-12-01' } })).toBe('deadline_invalid')
    expect(error({ kind: 'bounty', title: 'A bounty', payload: { usdcCents: 100, deadline: 'soon' } })).toBe('deadline_invalid')
    expect(valid({ kind: 'bounty', title: 'A bounty', payload: { usdcCents: 100, credits: 5, deadline: '2026-12-01' } }).payload)
      .toEqual({ kind: 'bounty', usdcCents: 100, credits: 5, deadline: '2026-12-01' })
  })

  it('caps the marketplace fee', () => {
    expect(error({ kind: 'revenue_share', title: 'Fee change', payload: { mode: 'dao_fee', feeBps: DAO_MAX_FEE_BPS + 1 } })).toBe('fee_invalid')
    expect(valid({ kind: 'revenue_share', title: 'Fee change', payload: { mode: 'dao_fee', feeBps: 250 } }).payload)
      .toEqual({ kind: 'revenue_share', mode: 'dao_fee', feeBps: 250 })
  })

  it('validates reward-round recipients (unique, positive, bounded)', () => {
    const base = { kind: 'revenue_share', title: 'Reward round', payload: { mode: 'reward_round', windowDays: 30 } }
    expect(error({ ...base, payload: { ...base.payload, recipients: [] } })).toBe('recipients_invalid')
    expect(error({ ...base, payload: { ...base.payload, recipients: [{ userId: USER, credits: 1 }, { userId: USER, credits: 2 }] } })).toBe('recipients_invalid')
    expect(error({ ...base, payload: { ...base.payload, windowDays: 12, recipients: [{ userId: USER, credits: 1 }] } })).toBe('window_invalid')
    const content = valid({ ...base, payload: { ...base.payload, recipients: [{ userId: USER, username: 'ada', credits: 40 }] } })
    expect(proposalCredits(content.payload)).toBe(40)
  })
})

describe('commitment', () => {
  const content: DaoProposalContent = { kind: 'grant', title: 'A grant', body: 'b', payload: { kind: 'grant', recipientWallet: WALLET, recipientUserId: null, usdcCents: 100, credits: 0 } }

  it('canonical JSON sorts keys at every depth and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe('{"a":{"c":null,"d":[3,1]},"b":1}')
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }))
  })

  it('hashes deterministically and changes with any field', async () => {
    const h = await proposalHash(content)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(await proposalHash({ ...content, payload: { ...content.payload } })).toBe(h)
    expect(await proposalHash({ ...content, body: 'c' })).not.toBe(h)
    expect(await proposalHash({ ...content, payload: { ...content.payload, usdcCents: 101 } as typeof content.payload })).not.toBe(h)
  })

  it('round-trips the hash through the descriptionLink', async () => {
    const h = await proposalHash(content)
    const link = proposalDescriptionLink('https://x.nexow.ai/', 'abc', h)
    expect(link).toBe(`https://x.nexow.ai/?community=dao&proposal=abc#h=${h}`)
    expect(hashFromDescriptionLink(link)).toBe(h)
    expect(hashFromDescriptionLink('https://x.nexow.ai/?community=dao')).toBeNull()
  })

  it('knows which kinds move USDC on chain', () => {
    expect(hasOnChainTransactions(content.payload)).toBe(true)
    expect(proposalUsdcCents(content.payload)).toBe(100)
    expect(hasOnChainTransactions({ kind: 'roadmap', area: 'product' })).toBe(false)
    expect(hasOnChainTransactions({ kind: 'revenue_share', mode: 'dao_fee', feeBps: 1 })).toBe(false)
  })
})
