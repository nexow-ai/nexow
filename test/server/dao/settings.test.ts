// @vitest-environment node
//
// The DAO is off unless fully configured, and the devnet weight override — which
// mints voting power without reputation — can never apply off devnet.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { daoSettings } from '../../../server/utils/dao/settings'

const ADDR = {
  NEXOW_DAO_REALM: 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw',
  NEXOW_DAO_COMMUNITY_MINT: 'So11111111111111111111111111111111111111112',
  NEXOW_DAO_COUNCIL_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  NEXOW_DAO_TREASURY_GOVERNANCE: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  NEXOW_DAO_BOUNTY_GOVERNANCE: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  NEXOW_DAO_FEE_PAYER_SECRET: '[1,2,3]',
  NEXOW_DAO_MINT_AUTHORITY_SECRET: '[4,5,6]'
}
const WEIGHTS = JSON.stringify({ 'ABC-User': 3, bad: -1, huge: 5000, frac: 1.5, ok: '8' })

const g = globalThis as { __env__?: Record<string, unknown> }
let saved: Record<string, unknown> | undefined

function settingsWith(env: Record<string, string>) {
  g.__env__ = { ...env }
  return daoSettings()
}

beforeEach(() => {
  saved = g.__env__
  // bun auto-loads the repo .env into process.env; keep it out of these cases.
  for (const name of ['NEXOW_SOLANA_CLUSTER', 'NEXOW_DAO_DEVNET_WEIGHTS', 'NEXOW_DAO_ENABLED', ...Object.keys(ADDR)]) {
    vi.stubEnv(name, '')
  }
})

afterEach(() => {
  g.__env__ = saved
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('daoSettings', () => {
  it('is enabled only when every address and both keys are set', () => {
    expect(settingsWith(ADDR).enabled).toBe(true)
    const { NEXOW_DAO_COUNCIL_MINT: _omit, ...partial } = ADDR
    const off = settingsWith(partial)
    expect(off.enabled).toBe(false)
    expect(off.missing).toEqual(['NEXOW_DAO_COUNCIL_MINT'])
  })

  it('treats a malformed address as missing', () => {
    expect(settingsWith({ ...ADDR, NEXOW_DAO_REALM: 'not-an-address' }).missing).toEqual(['NEXOW_DAO_REALM'])
  })

  it('honours the kill switch', () => {
    const s = settingsWith({ ...ADDR, NEXOW_DAO_ENABLED: 'off' })
    expect(s.enabled).toBe(false)
    expect(s.missing).toContain('NEXOW_DAO_ENABLED=off')
  })

  it('applies devnet weight overrides on devnet, keeping only sane integers', () => {
    const s = settingsWith({ ...ADDR, NEXOW_SOLANA_CLUSTER: 'devnet', NEXOW_DAO_DEVNET_WEIGHTS: WEIGHTS })
    expect(s.solana.cluster).toBe('devnet')
    expect(s.devnetWeights).toEqual({ 'abc-user': 3, ok: 8 })
  })

  it('ignores devnet weight overrides on mainnet', () => {
    const s = settingsWith({ ...ADDR, NEXOW_SOLANA_CLUSTER: 'mainnet-beta', NEXOW_DAO_DEVNET_WEIGHTS: WEIGHTS })
    expect(s.solana.cluster).toBe('mainnet-beta')
    expect(s.devnetWeights).toBeNull()
  })

  it('ignores them when the cluster is unset or unrecognised (defaults to mainnet)', () => {
    expect(settingsWith({ ...ADDR, NEXOW_DAO_DEVNET_WEIGHTS: WEIGHTS }).devnetWeights).toBeNull()
    expect(settingsWith({ ...ADDR, NEXOW_SOLANA_CLUSTER: 'testnet', NEXOW_DAO_DEVNET_WEIGHTS: WEIGHTS }).devnetWeights).toBeNull()
  })

  it('drops an unparseable override instead of throwing', () => {
    expect(settingsWith({ ...ADDR, NEXOW_SOLANA_CLUSTER: 'devnet', NEXOW_DAO_DEVNET_WEIGHTS: '{nope' }).devnetWeights).toBeNull()
  })

  describe('on Cloudflare Workers', () => {
    beforeEach(() => {
      vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    })

    it('turns the DAO off with a public Solana RPC, which refuses Workers', () => {
      for (const cluster of ['devnet', 'mainnet-beta']) {
        const s = settingsWith({ ...ADDR, NEXOW_SOLANA_CLUSTER: cluster })
        expect(s.enabled).toBe(false)
        expect(s.missing).toEqual(['NEXOW_SOLANA_RPC_URL'])
      }
      expect(settingsWith({ ...ADDR, NEXOW_SOLANA_RPC_URL: 'https://api.mainnet-beta.solana.com' }).enabled).toBe(false)
    })

    it('runs with a provider RPC', () => {
      const s = settingsWith({ ...ADDR, NEXOW_SOLANA_RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=x' })
      expect(s.enabled).toBe(true)
    })
  })

  it('keeps the public RPC usable outside Workers (bun scripts, nuxt dev)', () => {
    vi.stubGlobal('navigator', { userAgent: 'Node.js/22' })
    expect(settingsWith({ ...ADDR, NEXOW_SOLANA_CLUSTER: 'devnet' }).enabled).toBe(true)
  })
})
