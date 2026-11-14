// @vitest-environment node
//
// NXW's biggest holders: the chain's largest token accounts folded by OWNER (one wallet
// can hold several), zero balances dropped, top 10 — each with the Nexow member behind
// the wallet when it is linked (unlinked links don't count). Best effort: a chain
// failure is no holders and a database failure is faceless holders, never an error.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { Keypair } from '@solana/web3.js'
import { aggregateHolders, attachMembers, forgetNxwHolders, nxwHolders } from '../../../server/utils/dao/nxwHolders'
import { daoFixtureSettings, fakeDb, nxwMint, stubNet } from './nxwFixture'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

beforeEach(() => {
  forgetNxwHolders()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const wallet = () => Keypair.generate().publicKey.toBase58()
const settings = daoFixtureSettings()
const MINT = nxwMint.toBase58()

describe('aggregateHolders', () => {
  it('sums accounts by owner, drops empty ones, biggest first, at most ten', () => {
    const [a, b, c] = ['A', 'B', 'C']
    const out = aggregateHolders([
      { owner: a, units: 5_000_000n },
      { owner: b, units: 7_000_000n },
      { owner: a, units: 3_000_000n },
      { owner: c, units: 0n },
      { owner: null, units: 99_000_000n }
    ])
    expect(out).toEqual([{ wallet: a, units: 8_000_000n }, { wallet: b, units: 7_000_000n }])

    const many = Array.from({ length: 14 }, (_, i) => ({ owner: `w${String(i).padStart(2, '0')}`, units: BigInt(i + 1) }))
    const top = aggregateHolders(many)
    expect(top).toHaveLength(10)
    expect(top[0]).toEqual({ wallet: 'w13', units: 14n })
    expect(top.at(-1)).toEqual({ wallet: 'w04', units: 5n })
  })
})

describe('attachMembers', () => {
  it('puts the linked member’s face on a wallet, nulls on the rest', async () => {
    const [linked, unlinked, stranger] = [wallet(), wallet(), wallet()]
    const db = fakeDb({
      dao_members: [
        { wallet: linked, user_id: 'u1', unlinked_at: null },
        { wallet: unlinked, user_id: 'u2', unlinked_at: '2026-11-01T00:00:00Z' }
      ],
      profiles: [
        { id: 'u1', username: 'ada', avatar_url: 'https://a/ada.png' },
        { id: 'u2', username: 'bob', avatar_url: null }
      ]
    })
    const out = await attachMembers(db, [
      { wallet: linked, units: 2_500_000n },
      { wallet: unlinked, units: 1_000_000n },
      { wallet: stranger, units: 500_000n }
    ])
    expect(out).toEqual([
      { wallet: linked, amount: 2.5, userId: 'u1', username: 'ada', avatarUrl: 'https://a/ada.png' },
      { wallet: unlinked, amount: 1, userId: null, username: null, avatarUrl: null },
      { wallet: stranger, amount: 0.5, userId: null, username: null, avatarUrl: null }
    ])
  })

  it('keeps the holders, faceless, when the database fails', async () => {
    const w = wallet()
    const out = await attachMembers(fakeDb({}, ['dao_members']), [{ wallet: w, units: 1_000_000n }])
    expect(out).toEqual([{ wallet: w, amount: 1, userId: null, username: null, avatarUrl: null }])
  })
})

describe('nxwHolders', () => {
  function chainWith(accounts: { address: string; amount: string; owner: string | null; mint?: string }[]) {
    return stubNet({
      rpc: {
        getTokenLargestAccounts: ([mint]) => {
          expect(mint).toBe(MINT)
          return { value: accounts.map(a => ({ address: a.address, amount: a.amount, decimals: 6, uiAmount: Number(a.amount) / 1e6 })) }
        },
        getMultipleAccounts: ([addresses, opts]) => {
          expect(opts).toMatchObject({ encoding: 'jsonParsed' })
          return {
            value: (addresses as string[]).map((address) => {
              const a = accounts.find(x => x.address === address)!
              return a.owner == null
                ? null
                : { data: { program: 'spl-token', parsed: { type: 'account', info: { owner: a.owner, mint: a.mint ?? MINT, tokenAmount: { amount: a.amount } } } } }
            })
          }
        }
      }
    })
  }

  it('reads the largest accounts, resolves their owners in one call, and attaches members', async () => {
    const [ada, bob] = [wallet(), wallet()]
    const net = chainWith([
      { address: wallet(), amount: '4000000', owner: ada },
      { address: wallet(), amount: '3000000', owner: bob },
      { address: wallet(), amount: '2000000', owner: ada },
      { address: wallet(), amount: '0', owner: bob },
      { address: wallet(), amount: '9000000', owner: wallet(), mint: wallet() } // not an NXW account
    ])
    const db = fakeDb({
      dao_members: [{ wallet: ada, user_id: 'u-ada', unlinked_at: null }],
      profiles: [{ id: 'u-ada', username: 'ada', avatar_url: null }]
    })
    const out = await nxwHolders(settings, () => db)
    expect(out).toEqual([
      { wallet: ada, amount: 6, userId: 'u-ada', username: 'ada', avatarUrl: null },
      { wallet: bob, amount: 3, userId: null, username: null, avatarUrl: null }
    ])
    expect(net.calls.map(c => c.method)).toEqual(['getTokenLargestAccounts', 'getMultipleAccounts'])
    // The zero-balance account isn't even looked up.
    expect((net.calls[1]!.params[0] as string[])).toHaveLength(4)

    // Cached a minute: no second round trip.
    await nxwHolders(settings, () => db)
    expect(net.calls).toHaveLength(2)
  })

  it('is [] when the chain fails, never an error', async () => {
    stubNet({ rpc: { getTokenLargestAccounts: () => { throw new Error('Too large') } } })
    await expect(nxwHolders(settings, () => fakeDb({}))).resolves.toEqual([])
  })

  it('is [] without a mint, without touching the chain or the database', async () => {
    const net = stubNet()
    const getDb = vi.fn(() => fakeDb({}))
    expect(await nxwHolders(daoFixtureSettings({ nxwMint: '' }), getDb)).toEqual([])
    expect(net.calls).toEqual([])
    expect(getDb).not.toHaveBeenCalled()
  })

  it('shows holders faceless when there is no database client, and asks again next time', async () => {
    const ada = wallet()
    const net = chainWith([{ address: wallet(), amount: '1000000', owner: ada }])
    const out = await nxwHolders(settings, () => {
      throw new Error('Missing Supabase server key or URL')
    })
    expect(out).toEqual([{ wallet: ada, amount: 1, userId: null, username: null, avatarUrl: null }])
    await nxwHolders(settings, () => fakeDb({}))
    expect(net.calls.filter(c => c.method === 'getTokenLargestAccounts')).toHaveLength(2)
  })
})
