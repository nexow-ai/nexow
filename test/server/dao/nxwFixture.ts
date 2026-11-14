// Shared fixture for the NXW server tests: a DAO on devnet with throwaway keys, a fake
// Solana JSON-RPC + price feeds behind a stubbed `fetch` (no network), and a tiny
// in-memory stand-in for the two tables the holders read.

import { vi } from 'vitest'
import { Keypair, PublicKey } from '@solana/web3.js'
import type { DaoSettings } from '../../../server/utils/dao/settings'
import { HERMES_URL, COINBASE_URL } from '../../../server/utils/dao/solPrice'

export const GOV = 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw'
export const RPC_URL = 'https://rpc.fixture.test'
export const SOL_USD_ID = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'

export const feePayer = Keypair.generate()
export const authority = Keypair.generate()
export const nxwMint = Keypair.generate().publicKey
export const usdcMint = Keypair.generate().publicKey
const TREASURY_GOVERNANCE = Keypair.generate().publicKey

const secret = (k: Keypair) => JSON.stringify(Array.from(k.secretKey))

export function daoFixtureSettings(over: Partial<DaoSettings> = {}): DaoSettings {
  return {
    enabled: true,
    missing: [],
    solana: { cluster: 'devnet', rpcUrl: RPC_URL, usdcMint: usdcMint.toBase58() },
    programId: GOV,
    realm: Keypair.generate().publicKey.toBase58(),
    communityMint: Keypair.generate().publicKey.toBase58(),
    councilMint: Keypair.generate().publicKey.toBase58(),
    treasuryGovernance: TREASURY_GOVERNANCE.toBase58(),
    bountyGovernance: Keypair.generate().publicKey.toBase58(),
    councilWallets: [],
    feePayerSecret: secret(feePayer),
    mintAuthoritySecret: secret(authority),
    origin: 'https://x.nexow.ai',
    devnetWeights: null,
    nxwMint: nxwMint.toBase58(),
    ...over
  }
}
export type RpcHandler = (params: unknown[]) => unknown

export interface FakeNet {
  /** JSON-RPC method → result (or throw to answer an RPC error). */
  rpc: Record<string, RpcHandler>
  /** Price feed bodies; null = the feed answers 500. */
  hermes: unknown
  coinbase: unknown
  calls: { method: string; params: unknown[] }[]
  priceCalls: string[]
}

export function hermesBody(price: string, expo: number, publishTime = Math.floor(Date.now() / 1000), conf = '1000000') {
  return { parsed: [{ id: SOL_USD_ID, price: { price, conf, expo, publish_time: publishTime } }] }
}

export function coinbaseBody(amount: string) {
  return { data: { amount, base: 'SOL', currency: 'USD' } }
}

/** Stub global fetch: the fixture RPC by method, the two price feeds by URL. */
export function stubNet(net: Partial<FakeNet> = {}): FakeNet {
  const state: FakeNet = { rpc: {}, hermes: null, coinbase: null, calls: [], priceCalls: [], ...net }
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === HERMES_URL || url === COINBASE_URL) {
      state.priceCalls.push(url)
      const body = url === HERMES_URL ? state.hermes : state.coinbase
      return body == null ? new Response('down', { status: 500 }) : Response.json(body)
    }
    if (url !== RPC_URL) throw new Error(`unexpected fetch ${url}`)
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] }
    state.calls.push({ method, params })
    const handler = state.rpc[method]
    if (!handler) return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: `no fixture for ${method}` } })
    try {
      return Response.json({ jsonrpc: '2.0', id: 1, result: await handler(params) })
    } catch (err) {
      return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: String((err as Error).message) } })
    }
  }))
  return state
}

export const BLOCKHASH = Keypair.generate().publicKey.toBase58()

// --- a tiny table store for dao_members / profiles ------------------------------

type Row = Record<string, unknown>

/** Enough of the PostgREST builder for `.select().in().is()` reads. */
export function fakeDb(tables: Record<string, Row[]>, failOn: string[] = []) {
  return {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = []
      const builder = {
        select: () => builder,
        in: (col: string, values: unknown[]) => {
          filters.push(r => values.includes(r[col]))
          return builder
        },
        is: (col: string, value: unknown) => {
          filters.push(r => (r[col] ?? null) === value)
          return builder
        },
        then(resolve: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) {
          if (failOn.includes(table)) return Promise.resolve(resolve({ data: null, error: { message: `${table} down` } }))
          return Promise.resolve(resolve({ data: (tables[table] ?? []).filter(r => filters.every(f => f(r))), error: null }))
        }
      }
      return builder
    }
  } as never
}

export const pk = (k: PublicKey | Keypair) => ('publicKey' in k ? k.publicKey : k).toBase58()
