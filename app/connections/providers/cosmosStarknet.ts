// Keplr (Cosmos) and Argent (Starknet) — watch-only wallets read by PUBLIC address,
// keyless, browser-direct, like the other wallet connectors. Verified live 2026-12-08:
//   - Cosmos: the chain-registry REST proxy rest.cosmos.directory (CORS *) serves
//     every Cosmos SDK chain's LCD: bank balances, staking delegations and IBC
//     denom traces. The address's bech32 prefix picks the chain (cosmos1…, osmo1…).
//     Chains that share Cosmos' coin type 118 share the same key, so the same
//     account on all of them is the same 20 bytes under another prefix: the
//     `chain` select can read all of them at once, as Keplr itself shows them.
//   - Starknet: publicnode's Starknet JSON-RPC (CORS *) answers starknet_call; each
//     known ERC-20's balance_of(account) returns a u256 as [low, high].
//   - Prices: DefiLlama's coins API by CoinGecko id.
// A 0x + 40-hex address on either venue is an Ethereum account (Keplr and Argent
// both hold one) and goes to the shared EVM engine (Blockscout).

import type { AccountSummary, Position, VenueRestParams } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { noCandles } from './lib/accountOnly'
import { makeEvmWalletProvider } from './lib/evmWallet'
import { shortAddress, sortHoldings, walletAccountSummary, walletErr, walletPosition, type WalletHolding } from './lib/wallet'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

const LLAMA_PRICES = 'https://coins.llama.fi/prices/current/'

async function usdPrices(geckoIds: string[]): Promise<Record<string, number>> {
  const ids = [...new Set(geckoIds)].filter(Boolean)
  if (!ids.length) return {}
  try {
    const res = await $fetch<{ coins?: Record<string, { price?: number }> }>(
      LLAMA_PRICES + ids.map((i) => `coingecko:${i}`).join(',')
    )
    return Object.fromEntries(ids.map((i) => [i, Number(res?.coins?.[`coingecko:${i}`]?.price) || 0]))
  } catch {
    return {} // a failed price read leaves balances unpriced, never hidden
  }
}

/** base units (string, possibly huge) → token units. */
export function fromBaseUnits(amount: string | bigint, decimals: number): number {
  const v = typeof amount === 'bigint' ? amount : BigInt(amount || '0')
  const scale = 10n ** BigInt(decimals)
  return Number(v / scale) + Number(v % scale) / Number(scale)
}

// ── bech32 (BIP-173) ───────────────────────────────────────────────────────

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]

function polymod(values: number[]): number {
  let chk = 1
  for (const v of values) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!
  }
  return chk >>> 0
}
const hrpExpand = (hrp: string) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)]

/** Decode a bech32 address; null when malformed or the checksum fails. */
export function bech32Decode(address: string): { prefix: string; words: number[] } | null {
  const a = (address || '').trim()
  if (a !== a.toLowerCase() && a !== a.toUpperCase()) return null
  const s = a.toLowerCase()
  const sep = s.lastIndexOf('1')
  if (sep < 1 || sep + 7 > s.length || s.length > 90) return null
  const prefix = s.slice(0, sep)
  const data: number[] = []
  for (const c of s.slice(sep + 1)) {
    const d = CHARSET.indexOf(c)
    if (d < 0) return null
    data.push(d)
  }
  if (polymod([...hrpExpand(prefix), ...data]) !== 1) return null
  return { prefix, words: data.slice(0, -6) }
}

export function bech32Encode(prefix: string, words: number[]): string {
  const mod = polymod([...hrpExpand(prefix), ...words, 0, 0, 0, 0, 0, 0]) ^ 1
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31)
  return `${prefix}1${[...words, ...checksum].map((d) => CHARSET[d]).join('')}`
}

// ── Cosmos ─────────────────────────────────────────────────────────────────

export interface CosmosChain {
  /** cosmos.directory chain name. */
  dir: string
  label: string
  prefix: string
  denom: string
  decimals: number
  symbol: string
  gecko: string
  /** Shares Cosmos Hub's coin type 118 (same key → same account bytes). */
  coin118: boolean
}

const c = (dir: string, label: string, prefix: string, denom: string, decimals: number, symbol: string, gecko: string, coin118 = true): CosmosChain =>
  ({ dir, label, prefix, denom, decimals, symbol, gecko, coin118 })

export const COSMOS_CHAINS: CosmosChain[] = [
  c('cosmoshub', 'Cosmos Hub', 'cosmos', 'uatom', 6, 'ATOM', 'cosmos'),
  c('osmosis', 'Osmosis', 'osmo', 'uosmo', 6, 'OSMO', 'osmosis'),
  c('celestia', 'Celestia', 'celestia', 'utia', 6, 'TIA', 'celestia'),
  c('dydx', 'dYdX Chain', 'dydx', 'adydx', 18, 'DYDX', 'dydx-chain'),
  c('akash', 'Akash', 'akash', 'uakt', 6, 'AKT', 'akash-network'),
  c('axelar', 'Axelar', 'axelar', 'uaxl', 6, 'AXL', 'axelar'),
  c('neutron', 'Neutron', 'neutron', 'untrn', 6, 'NTRN', 'neutron-3'),
  c('stride', 'Stride', 'stride', 'ustrd', 6, 'STRD', 'stride'),
  c('juno', 'Juno', 'juno', 'ujuno', 6, 'JUNO', 'juno-network'),
  c('stargaze', 'Stargaze', 'stars', 'ustars', 6, 'STARS', 'stargaze'),
  c('noble', 'Noble', 'noble', 'uusdc', 6, 'USDC', 'usd-coin'),
  c('sei', 'Sei', 'sei', 'usei', 6, 'SEI', 'sei-network'),
  c('kava', 'Kava', 'kava', 'ukava', 6, 'KAVA', 'kava', false),
  c('injective', 'Injective', 'inj', 'inj', 18, 'INJ', 'injective-protocol', false),
  c('dymension', 'Dymension', 'dym', 'adym', 18, 'DYM', 'dymension', false)
]

/** Base denoms reached over IBC that can be valued (any chain's native coin, plus
 *  the usual bridged stables). Unknown IBC denoms are left out, not guessed. */
const KNOWN_DENOMS: Record<string, { symbol: string; decimals: number; gecko: string }> = {
  ...Object.fromEntries(COSMOS_CHAINS.map((x) => [x.denom, { symbol: x.symbol, decimals: x.decimals, gecko: x.gecko }])),
  'uusdc': { symbol: 'USDC', decimals: 6, gecko: 'usd-coin' },
  'uusdt': { symbol: 'USDT', decimals: 6, gecko: 'tether' },
  'stuatom': { symbol: 'stATOM', decimals: 6, gecko: 'stride-staked-atom' },
  'stuosmo': { symbol: 'stOSMO', decimals: 6, gecko: 'stride-staked-osmo' },
  'stutia': { symbol: 'stTIA', decimals: 6, gecko: 'stride-staked-tia' }
}

const MAX_IBC_LOOKUPS = 20

export function cosmosChainFor(address: string): CosmosChain | null {
  const d = bech32Decode(address)
  if (!d) return null
  return COSMOS_CHAINS.find((x) => x.prefix === d.prefix) ?? null
}

export function normalizeCosmosAddress(address: string): { address: string; chain: CosmosChain } {
  const a = (address || '').trim().toLowerCase()
  const chain = cosmosChainFor(a)
  if (!chain) {
    throw new Error(
      `Enter a Cosmos address with a valid checksum on a supported chain (${COSMOS_CHAINS.map((x) => `${x.prefix}1…`).join(', ')})`
    )
  }
  return { address: a, chain }
}

/** The (chain, address) pairs a connection reads: the address's own chain, or —
 *  with chain 'all' and a coin-type-118 address — every coin-118 chain. */
export function cosmosTargets(address: string, chainMode?: string | null): { chain: CosmosChain; address: string }[] {
  const { address: a, chain } = normalizeCosmosAddress(address)
  if ((chainMode ?? 'own') !== 'all' || !chain.coin118) return [{ chain, address: a }]
  const words = bech32Decode(a)!.words
  return COSMOS_CHAINS.filter((x) => x.coin118).map((x) => ({ chain: x, address: bech32Encode(x.prefix, words) }))
}

async function lcd<T>(chain: CosmosChain, path: string): Promise<T> {
  try {
    return (await $fetch<T>(`https://rest.cosmos.directory/${chain.dir}${path}`)) as T
  } catch (err) {
    throw walletErr(err, `${chain.label} (cosmos.directory) request failed`)
  }
}

async function ibcBase(chain: CosmosChain, hash: string): Promise<string | null> {
  try {
    const r = await lcd<{ denom?: { base?: string } }>(chain, `/ibc/apps/transfer/v1/denoms/${hash}`)
    if (r?.denom?.base) return r.denom.base
  } catch { /* older ibc-go: denom_traces */ }
  try {
    const r = await lcd<{ denom_trace?: { base_denom?: string } }>(chain, `/ibc/apps/transfer/v1/denom_traces/${hash}`)
    return r?.denom_trace?.base_denom ?? null
  } catch {
    return null
  }
}

interface RawCoin { denom: string; units: number; symbol: string; gecko: string; staked?: boolean }

async function readCosmos(chain: CosmosChain, address: string): Promise<RawCoin[]> {
  const [bank, staking] = await Promise.all([
    lcd<{ balances?: { denom: string; amount: string }[] }>(chain, `/cosmos/bank/v1beta1/balances/${address}?pagination.limit=200`),
    lcd<{ delegation_responses?: { balance?: { denom: string; amount: string } }[] }>(
      chain,
      `/cosmos/staking/v1beta1/delegations/${address}`
    ).catch(() => ({ delegation_responses: [] }))
  ])
  const out: RawCoin[] = []
  let lookups = 0
  for (const b of bank?.balances ?? []) {
    let base = b.denom
    if (b.denom.startsWith('ibc/')) {
      if (lookups++ >= MAX_IBC_LOOKUPS) continue
      base = (await ibcBase(chain, b.denom.slice(4))) ?? ''
    }
    const known = KNOWN_DENOMS[base]
    if (!known) continue
    const units = fromBaseUnits(b.amount, known.decimals)
    if (units > 0) out.push({ denom: base, units, symbol: known.symbol, gecko: known.gecko })
  }
  const staked = (staking?.delegation_responses ?? []).reduce((s, d) => s + BigInt(d.balance?.amount || '0'), 0n)
  if (staked > 0n) out.push({ denom: chain.denom, units: fromBaseUnits(staked, chain.decimals), symbol: `${chain.symbol} (staked)`, gecko: chain.gecko, staked: true })
  return out
}

/** Coins across the targets → priced holdings (same symbol merged). */
export async function cosmosHoldings(targets: { chain: CosmosChain; address: string }[]): Promise<WalletHolding[]> {
  const settled = await Promise.allSettled(targets.map((t) => readCosmos(t.chain, t.address)))
  const failed = settled.filter((s) => s.status === 'rejected')
  if (failed.length === settled.length) throw (failed[0] as PromiseRejectedResult).reason
  const coins = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []))
  const prices = await usdPrices(coins.map((x) => x.gecko))
  const by = new Map<string, WalletHolding>()
  for (const x of coins) {
    const price = prices[x.gecko] ?? 0
    const h = by.get(x.symbol) ?? { symbol: x.symbol, units: 0, price, usd: 0, native: !x.staked && COSMOS_CHAINS.some((ch) => ch.denom === x.denom) }
    h.units += x.units
    h.usd += x.units * price
    by.set(x.symbol, h)
  }
  return sortHoldings([...by.values()], 100)
}

// ── Starknet ───────────────────────────────────────────────────────────────

export const STARKNET_RPC = 'https://starknet-rpc.publicnode.com'
/** sn_keccak('balance_of') */
const BALANCE_OF = '0x35a73cd311a05d46deda634c5ee045db92f811b4e74bca4437fcb5302b7af33'

export const STARKNET_TOKENS: { symbol: string; address: string; decimals: number; gecko: string; native?: boolean }[] = [
  { symbol: 'ETH', address: '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7', decimals: 18, gecko: 'ethereum', native: true },
  { symbol: 'STRK', address: '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d', decimals: 18, gecko: 'starknet', native: true },
  { symbol: 'USDC', address: '0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb', decimals: 6, gecko: 'usd-coin' },
  { symbol: 'USDC.e', address: '0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8', decimals: 6, gecko: 'usd-coin' },
  { symbol: 'USDT', address: '0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8', decimals: 6, gecko: 'tether' },
  { symbol: 'WBTC', address: '0x03fe2b97c1fd336e750087d68b9b867997fd64a2661ff3ca5a7c771641e8e7ac', decimals: 8, gecko: 'wrapped-bitcoin' },
  { symbol: 'DAI', address: '0x05574eb6b8789a91466f902c380d978e472db68170ff82a5b650b95a58ddf4ad', decimals: 18, gecko: 'dai' },
  { symbol: 'wstETH', address: '0x042b8f0484674ca266ac5d08e4ac6a3fe65bd3129795def2dca5c34ecc5f96d2', decimals: 18, gecko: 'wrapped-steth' }
]

/** A Starknet account address: a felt, 0x + 1–64 hex. Anything that is exactly 40
 *  hex is an Ethereum address and is NOT taken as Starknet. Normalized to 64 hex. */
export function isStarknetAddress(address: string): boolean {
  const a = (address || '').trim()
  return /^0x[0-9a-fA-F]{41,64}$/.test(a)
}

export function normalizeStarknetAddress(address: string): string {
  const a = (address || '').trim()
  if (!isStarknetAddress(a)) throw new Error('Enter a Starknet account address (0x followed by up to 64 hex digits)')
  return `0x${a.slice(2).toLowerCase().padStart(64, '0')}`
}

/** u256 as [low, high] felts → bigint. */
export function u256(result: string[] | undefined): bigint {
  const [lo = '0x0', hi = '0x0'] = result ?? []
  return BigInt(lo) + (BigInt(hi) << 128n)
}

async function starknetCall(contract: string, calldata: string[]): Promise<string[]> {
  let res: { result?: string[]; error?: { message?: string } }
  try {
    res = await $fetch<{ result?: string[]; error?: { message?: string } }>(STARKNET_RPC, {
      method: 'POST',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'starknet_call',
        params: { request: { contract_address: contract, entry_point_selector: BALANCE_OF, calldata }, block_id: 'latest' }
      }
    })
  } catch (err) {
    throw walletErr(err, 'Starknet RPC request failed')
  }
  if (res?.error) throw new Error(`Starknet RPC: ${res.error.message ?? 'call failed'}`)
  return res?.result ?? []
}

export async function starknetHoldings(address: string): Promise<WalletHolding[]> {
  const a = normalizeStarknetAddress(address)
  const settled = await Promise.allSettled(STARKNET_TOKENS.map((t) => starknetCall(t.address, [a])))
  const failed = settled.filter((s) => s.status === 'rejected')
  if (failed.length === settled.length) throw (failed[0] as PromiseRejectedResult).reason
  const held = STARKNET_TOKENS.map((t, i) => {
    const s = settled[i]!
    return { t, units: s.status === 'fulfilled' ? fromBaseUnits(u256(s.value), t.decimals) : 0 }
  }).filter((x) => x.units > 0)
  const prices = await usdPrices(held.map((x) => x.t.gecko))
  return sortHoldings(
    held.map(({ t, units }) => {
      const price = prices[t.gecko] ?? 0
      return { symbol: t.symbol, units, price, usd: units * price, native: t.native }
    }),
    100
  )
}

// ── Venues ─────────────────────────────────────────────────────────────────

const EVM40 = /^0x[0-9a-fA-F]{40}$/

function storedAddress(conn: ProviderConnection | null, name: string): string {
  const a = (conn?.apiKey || conn?.meta?.accountId || '').trim()
  if (!a) throw new Error(`Add a wallet address to this ${name} connection to read its balances and holdings`)
  return a
}

interface DualOpts {
  id: string
  name: string
  description: string
  /** The non-EVM engine's address test, holdings and a cheap probe for validate(). */
  accepts: (a: string) => boolean
  formats: string
  holdings: (address: string, conn: ProviderConnection | null) => Promise<WalletHolding[]>
  normalize: (a: string) => string
}

/** A wallet that is EITHER an Ethereum (0x…40) account → shared EVM engine, OR an
 *  account on its own chain family. */
function makeDualWallet(o: DualOpts): MarketProvider {
  const evm = makeEvmWalletProvider({ id: o.id, name: o.name, description: o.description })
  const isEvm = (a: string) => EVM40.test(a)
  const check = (a: string) => {
    if (!isEvm(a) && !o.accepts(a)) throw new Error(`Enter a valid ${o.name} public address (with its checksum) — supported formats: ${o.formats}, Ethereum (0x… 40 hex)`)
  }
  return {
    id: o.id,
    name: o.name,
    description: o.description,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    ...noCandles(o.name),
    async validate(creds): Promise<ValidateResult> {
      const a = (creds.apiKey || '').trim()
      check(a)
      if (isEvm(a)) return evm.validate!(creds)
      const address = o.normalize(a)
      await o.holdings(address, { providerId: o.id, apiKey: address, meta: creds.meta ?? {} } as ProviderConnection)
      const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USD' }]
      return { accounts }
    },
    async fetchAccount(conn): Promise<AccountSummary> {
      const a = storedAddress(conn, o.name)
      check(a)
      if (isEvm(a)) return evm.fetchAccount!(conn)
      const address = o.normalize(a)
      return walletAccountSummary(o.id, address, await o.holdings(address, conn))
    },
    async fetchPositions(conn): Promise<Position[]> {
      const a = storedAddress(conn, o.name)
      check(a)
      if (isEvm(a)) return evm.fetchPositions!(conn)
      return (await o.holdings(o.normalize(a), conn)).map((h) => walletPosition(o.id, h))
    },
    async restGet(params: VenueRestParams, conn): Promise<unknown> {
      if ((params.path || '').replace(/\/+$/, '') !== '/holdings') throw new Error(`${o.name} supports path '/holdings'`)
      const a = storedAddress(conn, o.name)
      check(a)
      if (isEvm(a)) return (await evm.fetchPositions!(conn)).map((p) => ({ symbol: p.symbol, units: p.units, price: p.averagePrice, usd: p.marginUsed }))
      return o.holdings(o.normalize(a), conn)
    }
  }
}

export const keplr: MarketProvider = makeDualWallet({
  id: 'keplr',
  name: 'Keplr',
  description:
    'Watch-only Keplr wallet by public address (keyless). A Cosmos address (cosmos1…, osmo1…, celestia1…, dydx1…, inj1…, …) reads ' +
    'spendable balances, IBC tokens with a known base denom and staked amounts via cosmos.directory, priced in USD; with Network ' +
    '"All Cosmos chains" a coin-type-118 address is read on every such chain at once. An Ethereum address (0x…) reads like the ' +
    "other EVM wallets. ctx.data.account() / positions(), or ctx.data.venueGet({ provider: 'keplr', path: '/holdings' }). No keys, no signing.",
  accepts: (a) => cosmosChainFor(a) !== null,
  formats: 'Cosmos bech32 (cosmos1…, osmo1…, celestia1…, …)',
  normalize: (a) => normalizeCosmosAddress(a).address,
  holdings: (address, conn) => cosmosHoldings(cosmosTargets(address, conn?.meta?.cosmosChain))
})

export const argent: MarketProvider = makeDualWallet({
  id: 'argent',
  name: 'Argent',
  description:
    'Watch-only Argent wallet by public address (keyless). A Starknet account (0x… up to 64 hex) reads ETH, STRK, USDC, USDT, WBTC, ' +
    'DAI and wstETH balances on-chain through publicnode, priced in USD; an Ethereum address (0x… 40 hex) reads like the other EVM ' +
    "wallets. ctx.data.account() / positions(), or ctx.data.venueGet({ provider: 'argent', path: '/holdings' }). No keys, no signing.",
  accepts: isStarknetAddress,
  formats: 'Starknet (0x… up to 64 hex)',
  normalize: normalizeStarknetAddress,
  holdings: (address) => starknetHoldings(address)
})

export const COSMOS_STARKNET_PROVIDERS: Record<string, MarketProvider> = { keplr, argent }
