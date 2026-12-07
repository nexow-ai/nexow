// @vitest-environment node
//
// LIVE wallet-connector verification. Both wallet families are KEYLESS,
// watch-only, and BROWSER-DIRECT (no Nitro proxy — the polymarket transport
// shape), so every test asserts CORS on the real response as well as the data:
//   - Phantom  -> Jupiter lite-api (Solana balances + token prices)
//   - MetaMask -> Blockscout /api/v2 (EVM balances + priced ERC-20s)
// Trust Wallet, Coinbase Wallet, and Ledger are the SAME Blockscout machinery
// (app/connections/providers/lib/evmWallet.ts makeEvmWalletProvider) with only
// pairing/branding differences, so the Blockscout tests cover all four EVM
// venues — there is no separate HTTP surface to test per wallet. The same holds
// for the paste-only venues (Rainbow, Rabby, Safe, Solflare) and the multi-chain
// ones, whose only new surface is Bitcoin via mempool.space (tested last).
//
// The probed addresses are famous, permanently-busy PUBLIC addresses (reading
// them is what any block explorer does); they guarantee non-empty holdings.
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import {
  WSOL_MINT,
  buildSolanaHoldings,
  splitJupiterBalances,
  type JupiterBalance,
  type JupiterTokenInfo
} from '~/connections/providers/phantom'
import {
  EVM_CHAINS,
  mapBlockscoutToken,
  nativeHolding,
  type BlockscoutAddress,
  type BlockscoutTokenBalance
} from '~/connections/providers/lib/evmWallet'
import {
  bitcoinHoldings,
  mapEsploraTx,
  satsBalance,
  type EsploraAddress,
  type EsploraTx
} from '~/connections/providers/lib/btcWallet'
import { LIVE, NET, corsAllowed, liveGet, skipIfTransientServerError } from './liveHelpers'

/** Binance's Solana hot wallet — one of the busiest addresses on the chain. */
const SOLANA_ADDRESS = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

/** vitalik.eth — permanently holds ETH plus many priced ERC-20s. */
const EVM_ADDRESS = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045'

// ---------------------------------------------------------------------------
// Phantom -> Jupiter lite-api (phantom.ts fetchBalances/fetchTokenInfo).
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: phantom (Jupiter lite-api, browser-direct keyless)', () => {
  it('/ultra/v1/balances returns real SOL balances the adapter splits (CORS)', NET, async () => {
    const { status, acao, json } = await liveGet(`https://lite-api.jup.ag/ultra/v1/balances/${SOLANA_ADDRESS}`)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Jupiter balances ACAO was ${acao}`).toBe(true)
    const { sol, tokens } = splitJupiterBalances(json as Record<string, JupiterBalance>)
    expect(sol).toBeGreaterThan(0)
    // A hot wallet always holds SPL tokens too; frozen accounts were dropped.
    expect(tokens.length).toBeGreaterThan(0)
    for (const t of tokens) expect(t.units).toBeGreaterThan(0)
  })

  it('/tokens/v2/search prices SOL via the wrapped-SOL mint (CORS)', NET, async () => {
    const { status, acao, json } = await liveGet(`https://lite-api.jup.ag/tokens/v2/search?query=${WSOL_MINT}`)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Jupiter token search ACAO was ${acao}`).toBe(true)
    const list = json as JupiterTokenInfo[]
    const wsol = list.find((t) => t.id === WSOL_MINT)
    expect(wsol, 'wrapped-SOL mint missing from token search').toBeTruthy()
    expect(Number(wsol!.usdPrice)).toBeGreaterThan(0)
    // The adapter's join: 1 SOL priced through the wrapped-SOL info.
    const info = new Map<string, JupiterTokenInfo>([[WSOL_MINT, wsol!]])
    const holdings = buildSolanaHoldings(1, [], info)
    expect(holdings).toHaveLength(1)
    expect(holdings[0]!.symbol).toBe('SOL')
    expect(holdings[0]!.native).toBe(true)
    expect(holdings[0]!.usd).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// MetaMask / Trust Wallet / Coinbase Wallet / Ledger -> Blockscout /api/v2
// (lib/evmWallet.ts blockscoutGet + fetchChainHoldings).
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: metamask + evm wallets (Blockscout, browser-direct keyless)', () => {
  const chain = EVM_CHAINS.ethereum!

  it('/addresses/{hash} returns a priced native balance nativeHolding maps (CORS *)', NET, async (ctx) => {
    const { status, acao, json } = await liveGet(`${chain.base}/api/v2/addresses/${EVM_ADDRESS}`)
    skipIfTransientServerError(ctx, 'Blockscout address', status)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Blockscout address ACAO was ${acao}`).toBe(true)
    const holding = nativeHolding(json as BlockscoutAddress, chain)
    expect(holding, 'no native ETH holding mapped').toBeTruthy()
    expect(holding!.symbol).toBe('ETH')
    expect(holding!.units).toBeGreaterThan(0)
    expect(holding!.price, 'exchange_rate missing/zero — USD pricing broken').toBeGreaterThan(0)
    expect(holding!.usd).toBeGreaterThan(0)
    expect(holding!.native).toBe(true)
  })

  it('/addresses/{hash}/token-balances yields priced ERC-20s via mapBlockscoutToken (CORS *)', NET, async (ctx) => {
    const { status, acao, json } = await liveGet(`${chain.base}/api/v2/addresses/${EVM_ADDRESS}/token-balances`)
    skipIfTransientServerError(ctx, 'Blockscout token-balances', status)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Blockscout token-balances ACAO was ${acao}`).toBe(true)
    const rows = json as BlockscoutTokenBalance[]
    expect(Array.isArray(rows)).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
    // The spam filter must still let real, priced tokens through.
    const holdings = rows.map(mapBlockscoutToken).filter((h): h is NonNullable<typeof h> => h !== null)
    expect(holdings.length, 'no priced ERC-20 survived the spam filter').toBeGreaterThan(0)
    for (const h of holdings) {
      expect(h.units).toBeGreaterThan(0)
      expect(h.price).toBeGreaterThan(0)
      expect(Number.isFinite(h.usd)).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------
// Bitcoin -> mempool.space Esplora (lib/btcWallet.ts), the third engine behind
// the multi-chain venues (Trezor, Exodus, Bitget Wallet). Their EVM and
// Solana addresses go through the Blockscout / Jupiter paths tested above.
// ---------------------------------------------------------------------------

/** The genesis-block coinbase address — permanently funded, never spendable. */
const BITCOIN_ADDRESS = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'

describe.runIf(LIVE)('live: bitcoin wallets (mempool.space, browser-direct keyless)', () => {
  it('/api/address returns stats the adapter turns into a BTC balance (CORS)', NET, async () => {
    const { status, acao, json } = await liveGet(`https://mempool.space/api/address/${BITCOIN_ADDRESS}`)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `mempool.space address ACAO was ${acao}`).toBe(true)
    expect(satsBalance(json as EsploraAddress)).toBeGreaterThan(50 * 100_000_000)
  })

  it('/api/v1/prices serves a BTC/USD spot (CORS)', NET, async () => {
    const { status, acao, json } = await liveGet('https://mempool.space/api/v1/prices')
    expect(status).toBe(200)
    expect(corsAllowed(acao), `mempool.space prices ACAO was ${acao}`).toBe(true)
    const usd = (json as { USD?: number }).USD ?? 0
    expect(usd).toBeGreaterThan(1000)
    const [h] = bitcoinHoldings(100_000_000, usd)
    expect(h).toMatchObject({ symbol: 'BTC', units: 1, native: true })
  })

  it('/api/address/{addr}/txs maps to feed items (CORS)', NET, async () => {
    const { status, acao, json } = await liveGet(`https://mempool.space/api/address/${BITCOIN_ADDRESS}/txs`)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `mempool.space txs ACAO was ${acao}`).toBe(true)
    const posts = (json as EsploraTx[]).map((t) => mapEsploraTx(t, BITCOIN_ADDRESS, 'trezor'))
    expect(posts.length).toBeGreaterThan(0)
    for (const p of posts) {
      expect(p?.text).toMatch(/^(\[unconfirmed\] )?(Received|Sent) [\d.]+ BTC$|Self-transfer/)
      expect(p?.url).toMatch(/^https:\/\/mempool\.space\/tx\/[0-9a-f]{64}$/)
    }
  })

  it('answers 400 for a malformed address, which validate() relies on', NET, async () => {
    const { status } = await liveGet('https://mempool.space/api/address/1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb')
    expect(status).toBe(400)
  })
})
