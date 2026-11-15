// @vitest-environment node
//
// The NXW and treasury routes over the fixture chain: POST /api/dao/nxw/build takes an
// optional `pay` ('usdc' by default, so today's callers are untouched); GET
// /api/dao/nxw adds the holders and the SOL price, best effort (a dead feed or RPC
// gives [] / null, never a 500); GET /api/dao/treasury/history is empty, not a 500,
// when the chain can't be read.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { Keypair } from '@solana/web3.js'
import type { DaoNxw, DaoTreasuryHistory } from '~/dao/types'
import type { DaoSettings } from '../../../server/utils/dao/settings'
import { __resetSolPriceForTests } from '../../../server/utils/dao/solPrice'
import { forgetNxwHolders } from '../../../server/utils/dao/nxwHolders'
import { forgetTreasuryHistory } from '../../../server/utils/dao/treasuryHistory'
import { BLOCKHASH, daoFixtureSettings, fakeDb, feePayer, hermesBody, nxwMint, stubNet, type FakeNet } from './nxwFixture'

const state = vi.hoisted(() => ({
  settings: null as unknown as DaoSettings,
  body: undefined as unknown,
  db: null as unknown,
  headers: {} as Record<string, string>
}))

vi.mock('~~/server/utils/dao/settings', async importOriginal => ({
  ...(await importOriginal<typeof import('~~/server/utils/dao/settings')>()),
  requireDao: () => state.settings
}))
vi.mock('~~/server/utils/dao/route', async () => {
  const errors = await import('~~/server/utils/dao/errors')
  return {
    daoError: errors.daoError,
    txBytes: errors.txBytes,
    daoRoute: async () => ({ settings: state.settings, db: {}, userId: 'u1' })
  }
})
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => state.db }))

type Handler = (event: unknown) => Promise<any>
let build: Handler
let panel: Handler
let history: Handler

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => state.body)
  g.setResponseHeader = vi.fn((_e: unknown, name: string, value: string) => {
    state.headers[name] = value
  })
  build = (await import('~~/server/api/dao/nxw/build.post')).default as unknown as Handler
  panel = (await import('~~/server/api/dao/nxw/index.get')).default as unknown as Handler
  history = (await import('~~/server/api/dao/treasury/history.get')).default as unknown as Handler
})

const buyer = Keypair.generate()
const holderWallet = Keypair.generate().publicKey.toBase58()
let net: FakeNet

function chain(): FakeNet {
  return stubNet({
    hermes: hermesBody('14523000000', -8),
    rpc: {
      getTokenSupply: () => ({ value: { amount: '42000000' } }),
      getBalance: ([address]) => ({ value: address === feePayer.publicKey.toBase58() ? 2_000_000_000 : 5_000_000_000 }),
      getTokenAccountBalance: () => ({ value: { amount: '1000000000' } }),
      getLatestBlockhash: () => ({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1000 } }),
      getSignaturesForAddress: () => [],
      getTokenLargestAccounts: () => ({ value: [{ address: Keypair.generate().publicKey.toBase58(), amount: '42000000' }] }),
      getMultipleAccounts: () => ({ value: [{ data: { parsed: { info: { owner: holderWallet, mint: nxwMint.toBase58() } } } }] })
    }
  })
}

beforeEach(() => {
  state.settings = daoFixtureSettings()
  state.body = undefined
  state.headers = {}
  state.db = fakeDb({
    dao_members: [{ wallet: holderWallet, user_id: 'u-h', unlinked_at: null }],
    profiles: [{ id: 'u-h', username: 'holder', avatar_url: 'https://a/h.png' }]
  })
  __resetSolPriceForTests()
  forgetNxwHolders()
  forgetTreasuryHistory()
  net = chain()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/dao/nxw/build', () => {
  it('builds the USDC mint when no payment is named (unchanged)', async () => {
    state.body = { wallet: buyer.publicKey.toBase58(), amount: 2 }
    const res = await build({})
    expect(res).toEqual({ transaction: expect.any(String), amount: 2, usdc: 2 })
    state.body = { wallet: buyer.publicKey.toBase58(), amount: 2, pay: null }
    expect(await build({})).toHaveProperty('usdc', 2)
  })

  it('builds the SOL mint for pay: "sol"', async () => {
    state.body = { wallet: buyer.publicKey.toBase58(), amount: 2, pay: 'sol' }
    expect(await build({})).toEqual({ transaction: expect.any(String), amount: 2, lamports: 2 * 6_885_630, priceSol: 0.00688563 })
  })

  it('refuses a payment it doesn’t know', async () => {
    state.body = { wallet: buyer.publicKey.toBase58(), amount: 2, pay: 'btc' }
    await expect(build({})).rejects.toMatchObject({ statusCode: 400, data: { code: 'invalid', detail: 'pay' } })
  })
})

describe('GET /api/dao/nxw', () => {
  it('adds the holders (with their member) and the SOL price', async () => {
    const res = await panel({}) as DaoNxw
    expect(res.live).toBe(true)
    expect(res.supply).toBe(42)
    expect(res.priceSol).toBe(0.00688563)
    expect(res.holders).toEqual([{ wallet: holderWallet, amount: 42, userId: 'u-h', username: 'holder', avatarUrl: 'https://a/h.png' }])
  })

  it('answers [] and null, not a 500, when the holders and the price can’t be read', async () => {
    net.hermes = null
    net.coinbase = null
    net.rpc.getTokenLargestAccounts = () => {
      throw new Error('boom')
    }
    const res = await panel({}) as DaoNxw
    expect(res.live).toBe(true)
    expect(res.holders).toEqual([])
    expect(res.priceSol).toBeNull()
  })

  it('has no holders and no SOL price where NXW isn’t live', async () => {
    state.settings = daoFixtureSettings({ nxwMint: '' })
    const res = await panel({}) as DaoNxw
    expect(res).toMatchObject({ live: false, holders: [], priceSol: null })
    expect(net.priceCalls).toEqual([])
  })
})

describe('GET /api/dao/treasury/history', () => {
  it('returns the series and flows, cacheable for a minute', async () => {
    const res = await history({}) as DaoTreasuryHistory
    expect(res.flows).toEqual([])
    expect(res.series).toEqual([{ t: expect.any(Number), usdc: 1000 }])
    expect(state.headers['cache-control']).toBe('public, max-age=60')
  })

  it('is empty, not a 500, and not cached when the chain fails', async () => {
    delete net.rpc.getSignaturesForAddress
    const res = await history({}) as DaoTreasuryHistory
    expect(res).toEqual({ series: [], flows: [] })
    expect(state.headers['cache-control']).toBe('no-store')
  })
})
