// `@nexow/processors` — the processor library a widget backend may import.
//
// A processor is a DECLARATIVE, parameterized decision function over fetched data
// (candles, an account snapshot, a wallet snapshot): pure in → pure out, with the
// host doing every bit of I/O (fetching the data, persisting `state`, delivering
// the emitted signals). The catalog is bundled into the backend prelude as the
// virtual module `@nexow/processors`, so a backend's `backend/index.js` can
// `import { PROCESSORS } from '@nexow/processors'` and run the same edge-triggered
// logic the legacy bot runner did — on Workers, where eval()/new Function() are
// blocked, bundled parameterized processors are the only kind of logic there is.
//
// This module is a DOM-free, Nuxt-free, dependency-free leaf: its ONLY import is
// the `Candle`/`OpenTrade` types from ~/connections/contract. The server runtime,
// the codegen prompt and the client editor all import it without cycles.
// Everything here is pure and unit-tested (test/widgets/apps/processors.test.ts);
// no I/O, no eval, no ambient state.

import type { Candle, OpenTrade } from '~/connections/contract'

// ── cloud account venues ─────────────────────────────────────────────────────
//
// Venues whose PRIVATE account an `account` processor may watch server-side.
// Watching a real account tab-less means the user's broker credentials are stored
// server-side (encrypted) — a deliberate, opt-in break of local-first — so the set
// is intentionally small and read-only (watch, never trade). v1: OANDA. Shared by
// the store route, the executor's account fetch, the codegen prompt, and the UI.

export const CLOUD_ACCOUNT_PROVIDER_IDS = ['oanda'] as const
export type CloudAccountProvider = (typeof CLOUD_ACCOUNT_PROVIDER_IDS)[number]

export function isCloudAccountProvider(id: string): boolean {
  return (CLOUD_ACCOUNT_PROVIDER_IDS as readonly string[]).includes(id)
}

/** The processors a bot can be built from (the Tier-1 catalog). */
export type ProcessorKind =
  | 'threshold'
  | 'change'
  | 'crossover'
  | 'rsi'
  | 'volume-spike'
  | 'digest'
  | 'new-trade'
  | 'wallet-activity'
  | 'wallet-balance'

/** What data a processor operates on: keyless `candles` (Tier 1), a keyed
 *  `account` snapshot (Tier 2 — needs a stored cloud connection), or a keyless
 *  `wallet` snapshot (a PUBLIC address watched via Blockscout / Jupiter — no
 *  credential at all). The executor fetches the right one from `dataKind`. */
export type ProcessorDataKind = 'candles' | 'account' | 'wallet'

/** Where a bot reads its data from. Candle processors set symbol/interval;
 *  account processors set connectionId (the stored cloud broker to watch);
 *  wallet processors set a public address (+ chain for EVM wallets). */
export interface BotSource {
  /** Connected venue id, e.g. 'binance' (candles), 'oanda' (account), or
   *  'metamask' (wallet). */
  provider: string
  /** Candle processors: instrument in the venue's own format. */
  symbol?: string
  /** Candle processors: interval, e.g. '1m' '5m' '1h' '1d'. */
  interval?: string
  /** Candle processors: how many candles to pull (bounded by MAX_SOURCE_LIMIT). */
  limit?: number
  /** Account processors: the stored cloud connection (bot_connections id). */
  connectionId?: string
  /** Account processors: a specific sub-account id, if the connection reaches many. */
  account?: string
  /** Wallet processors: the PUBLIC address to watch (0x… for EVM wallets,
   *  base58 for phantom). Not a credential — it holds no signing power. */
  address?: string
  /** Wallet processors (EVM only): which chain to read, e.g. 'ethereum' 'base'.
   *  Defaults to ethereum; an unknown value fails at fetch time. */
  chain?: string
}

/** Wallet venues a bot can watch, split by how the snapshot is fetched. Ledger
 *  is EVM here because its watch-only path is a pasted EVM address. */
export const WALLET_BOT_EVM_PROVIDERS = ['metamask', 'coinbase_wallet', 'trust_wallet', 'ledger'] as const
export const WALLET_BOT_PROVIDERS = [...WALLET_BOT_EVM_PROVIDERS, 'phantom'] as const

export function isWalletBotProvider(id: string): boolean {
  return (WALLET_BOT_PROVIDERS as readonly string[]).includes(id)
}

/** One recent wallet transaction, pre-rendered for alerts. */
export interface WalletTxBrief {
  id: string
  /** Human line, e.g. 'Sent 0.25 ETH to 0x12…cd'. */
  text: string
  /** Unix seconds, 0 when unknown. */
  time: number
}

/** What the executor fetches for a wallet processor: a keyless snapshot of the
 *  watched address (USD values from public indexers, txs newest-first). */
export interface WalletSnapshot {
  address: string
  /** Total portfolio USD value. */
  nav: number
  /** Native-coin sleeve USD value. */
  balance: number
  positionCount: number
  /** Recent transactions, newest first. Empty for venues with no keyless
   *  transaction feed (phantom). */
  txs: WalletTxBrief[]
}

/** The signal emitted when a processor fires. */
export interface BotSignalSpec {
  /** Event topic delivered into subscribing widgets (namespaced `bot:<id>`). */
  topic: string
  /** Static fields merged into every emitted payload (the processor adds computed ones). */
  payload?: Record<string, unknown>
}

/** The full declarative spec — what the AI generates and the client stores. */
export interface BotSpec {
  processor: ProcessorKind
  source: BotSource
  params: Record<string, unknown>
  signal: BotSignalSpec
}

/** One signal a processor decided to emit this run. */
export interface EmittedSignal {
  topic: string
  payload: Record<string, unknown>
}

/** What the runtime feeds a processor. Pure in → pure out: the runtime does the
 *  I/O (fetching `candles`, persisting `state`); the processor only decides. */
export interface ProcessorInput {
  spec: BotSpec
  /** Candle processors read this; account processors ignore it. */
  candles: Candle[]
  /** Account processors read this (the connection's open trades); candle
   *  processors ignore it. */
  trades?: OpenTrade[]
  /** Wallet processors read this (the watched address's keyless snapshot);
   *  other processors ignore it. */
  wallet?: WalletSnapshot
  /** Prior server-authoritative state (edge detection lives here). */
  state: Record<string, unknown>
  /** Run timestamp (unix ms) — passed in so the module stays deterministic/testable. */
  now: number
}

/** What a processor returns. `state` is a full replacement of the bot state. */
export interface ProcessorOutput {
  state: Record<string, unknown>
  signals: EmittedSignal[]
  logs: string[]
}

/** Catalog metadata + behaviour for one processor. `validate` guards the params
 *  (the spec comes from an LLM and from the client, so never trust it) and `run`
 *  is the pure decision function. */
export interface ProcessorDef {
  kind: ProcessorKind
  /** Which data the executor must fetch before running it. */
  dataKind: ProcessorDataKind
  label: string
  description: string
  /** Human/LLM-facing description of each param, used by the codegen prompt + UI. */
  params: string
  validate(params: Record<string, unknown>): string | null
  run(input: ProcessorInput): ProcessorOutput
}

export const MAX_SOURCE_LIMIT = 1000

// ── helpers (pure) ───────────────────────────────────────────────────────────

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const isPosInt = (v: unknown): v is number => isFiniteNum(v) && Number.isInteger(v) && v > 0

/** Simple moving average of the last `period` closes, or null if too few candles. */
function sma(candles: Candle[], period: number): number | null {
  if (candles.length < period || period <= 0) return null
  let sum = 0
  for (let i = candles.length - period; i < candles.length; i++) sum += candles[i]!.close
  return sum / period
}

const OHLC_FIELDS = ['open', 'high', 'low', 'close'] as const
type OhlcField = (typeof OHLC_FIELDS)[number]

const THRESHOLD_OPS = ['gt', 'lt', 'gte', 'lte'] as const
type ThresholdOp = (typeof THRESHOLD_OPS)[number]

function compare(a: number, op: ThresholdOp, b: number): boolean {
  switch (op) {
    case 'gt': return a > b
    case 'lt': return a < b
    case 'gte': return a >= b
    case 'lte': return a <= b
  }
}

// ── processors ───────────────────────────────────────────────────────────────
//
// Every processor is EDGE-TRIGGERED: it fires only on the transition into its
// condition (tracked via `state`), so a bot that runs every 15 minutes
// doesn't re-alert on the same standing condition each sweep. The first run
// after (re)creation only seeds state — it never fires — to avoid a spurious
// alert the moment a bot is switched on.

const threshold: ProcessorDef = {
  kind: 'threshold',
  dataKind: 'candles',
  label: 'Threshold alert',
  description: 'Emit a signal when a price field crosses a fixed level.',
  params: 'field: open|high|low|close (default close), op: gt|lt|gte|lte, value: number',
  validate(p) {
    if (p.field !== undefined && !OHLC_FIELDS.includes(p.field as OhlcField)) {
      return 'field must be one of open, high, low, close'
    }
    if (!THRESHOLD_OPS.includes(p.op as ThresholdOp)) return 'op must be one of gt, lt, gte, lte'
    if (!isFiniteNum(p.value)) return 'value must be a finite number'
    return null
  },
  run({ spec, candles, state, now }) {
    const logs: string[] = []
    const field = (spec.params.field as OhlcField) ?? 'close'
    const op = spec.params.op as ThresholdOp
    const value = spec.params.value as number
    const last = candles[candles.length - 1]
    if (!last) return { state, signals: [], logs: ['no candles'] }

    const observed = last[field] ?? last.close
    const matched = compare(observed, op, value)
    const prevMatched = state.matched === true
    const next = { ...state, matched, lastValue: observed, lastAt: now }

    // Edge into the condition, but not the seeding run (no prior `matched` key).
    const seeded = 'matched' in state
    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, field, op, value, observed, time: last.time } }],
        logs
      }
    }
    logs.push(seeded ? `no edge (matched=${matched})` : 'seeded')
    return { state: next, signals: [], logs }
  }
}

const change: ProcessorDef = {
  kind: 'change',
  dataKind: 'candles',
  label: 'Percent-change alert',
  description: 'Emit a signal when price moves by at least N% over a lookback window.',
  params: 'lookback: candles (int), pct: number (percent), direction: up|down|both (default both)',
  validate(p) {
    if (!isPosInt(p.lookback)) return 'lookback must be a positive integer'
    if (!isFiniteNum(p.pct) || p.pct <= 0) return 'pct must be a positive number'
    if (p.direction !== undefined && !['up', 'down', 'both'].includes(p.direction as string)) {
      return "direction must be one of up, down, both"
    }
    return null
  },
  run({ spec, candles, state, now }) {
    const logs: string[] = []
    const lookback = spec.params.lookback as number
    const pct = spec.params.pct as number
    const direction = (spec.params.direction as string) ?? 'both'
    if (candles.length <= lookback) return { state, signals: [], logs: [`need > ${lookback} candles`] }

    const last = candles[candles.length - 1]!
    const ref = candles[candles.length - 1 - lookback]!
    const changePct = ref.close === 0 ? 0 : ((last.close - ref.close) / ref.close) * 100
    const matched =
      direction === 'up' ? changePct >= pct
      : direction === 'down' ? changePct <= -pct
      : Math.abs(changePct) >= pct
    const prevMatched = state.matched === true
    const seeded = 'matched' in state
    const next = { ...state, matched, changePct, lastAt: now }

    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, changePct: Number(changePct.toFixed(4)), lookback, from: ref.close, to: last.close, time: last.time } }],
        logs
      }
    }
    logs.push(seeded ? `no edge (change=${changePct.toFixed(2)}%)` : 'seeded')
    return { state: next, signals: [], logs }
  }
}

const crossover: ProcessorDef = {
  kind: 'crossover',
  dataKind: 'candles',
  label: 'Moving-average crossover',
  description: 'Emit a signal when a fast SMA crosses a slow SMA (golden/death cross).',
  params: 'fast: period (int), slow: period (int), fast < slow',
  validate(p) {
    if (!isPosInt(p.fast)) return 'fast must be a positive integer'
    if (!isPosInt(p.slow)) return 'slow must be a positive integer'
    if ((p.fast as number) >= (p.slow as number)) return 'fast must be less than slow'
    return null
  },
  run({ spec, candles, state, now }) {
    const logs: string[] = []
    const fast = spec.params.fast as number
    const slow = spec.params.slow as number
    const fastMa = sma(candles, fast)
    const slowMa = sma(candles, slow)
    if (fastMa == null || slowMa == null) return { state, signals: [], logs: [`need >= ${slow} candles`] }

    const sign = fastMa > slowMa ? 1 : fastMa < slowMa ? -1 : 0
    const prevSign = typeof state.sign === 'number' ? state.sign : 0
    const seeded = 'sign' in state
    const next = { ...state, sign, fastMa, slowMa, lastAt: now }
    const last = candles[candles.length - 1]!

    // Fire only on a genuine crossing (sign flip between +1 and -1).
    if (seeded && sign !== 0 && prevSign !== 0 && sign !== prevSign) {
      const cross = sign > 0 ? 'bullish' : 'bearish'
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, cross, fast, slow, fastMa, slowMa, time: last.time } }],
        logs
      }
    }
    logs.push(seeded ? `no cross (sign=${sign})` : 'seeded')
    return { state: next, signals: [], logs }
  }
}

/** Cutler's RSI: simple averages of gains/losses over `period` closes (not
 *  Wilder's recursive smoothing — a pure function of the window, so the same
 *  candles always give the same value). Null if too few candles or a flat zero. */
export function rsiValue(candles: Candle[], period: number): number | null {
  if (period <= 0 || candles.length < period + 1) return null
  let gains = 0
  let losses = 0
  for (let i = candles.length - period; i < candles.length; i++) {
    const delta = candles[i]!.close - candles[i - 1]!.close
    if (delta >= 0) gains += delta
    else losses -= delta
  }
  if (gains === 0 && losses === 0) return 50
  if (losses === 0) return 100
  return 100 - 100 / (1 + gains / losses)
}

const rsi: ProcessorDef = {
  kind: 'rsi',
  dataKind: 'candles',
  label: 'RSI level alert',
  description: 'Emit a signal when the RSI enters an oversold/overbought zone (crosses below or above a level).',
  params: 'period: candles (int, default 14), level: 0-100 (default 30), direction: below|above (default below)',
  validate(p) {
    if (p.period !== undefined && (!isPosInt(p.period) || (p.period as number) < 2)) return 'period must be an integer >= 2'
    if (!isFiniteNum(p.level) || p.level < 0 || p.level > 100) return 'level must be a number between 0 and 100'
    if (p.direction !== undefined && !['below', 'above'].includes(p.direction as string)) {
      return "direction must be 'below' or 'above'"
    }
    return null
  },
  run({ spec, candles, state, now }) {
    const logs: string[] = []
    const period = (spec.params.period as number) ?? 14
    const level = spec.params.level as number
    const direction = (spec.params.direction as string) ?? 'below'
    const value = rsiValue(candles, period)
    if (value == null) return { state, signals: [], logs: [`need >= ${period + 1} candles`] }

    const matched = direction === 'below' ? value <= level : value >= level
    const prevMatched = state.matched === true
    const seeded = 'matched' in state
    const next = { ...state, matched, rsi: value, lastAt: now }
    const last = candles[candles.length - 1]!

    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, rsi: Number(value.toFixed(2)), period, level, direction, time: last.time } }],
        logs
      }
    }
    logs.push(seeded ? `no edge (rsi=${value.toFixed(2)})` : 'seeded')
    return { state: next, signals: [], logs }
  }
}

const volumeSpike: ProcessorDef = {
  kind: 'volume-spike',
  dataKind: 'candles',
  label: 'Volume-spike alert',
  description: 'Emit a signal when the latest candle trades at least N times the average volume of the lookback window.',
  params: 'lookback: candles (int, default 24), factor: multiple of average volume (number > 1, default 3)',
  validate(p) {
    if (!isPosInt(p.lookback)) return 'lookback must be a positive integer'
    if (!isFiniteNum(p.factor) || p.factor <= 1) return 'factor must be a number greater than 1'
    return null
  },
  run({ spec, candles, state, now }) {
    const logs: string[] = []
    const lookback = spec.params.lookback as number
    const factor = spec.params.factor as number
    if (candles.length <= lookback) return { state, signals: [], logs: [`need > ${lookback} candles`] }

    const last = candles[candles.length - 1]!
    if (typeof last.volume !== 'number') return { state, signals: [], logs: ['no volume data from this source'] }
    let sum = 0
    let counted = 0
    for (let i = candles.length - 1 - lookback; i < candles.length - 1; i++) {
      const v = candles[i]!.volume
      if (typeof v === 'number') { sum += v; counted++ }
    }
    if (!counted) return { state, signals: [], logs: ['no volume data from this source'] }
    const avg = sum / counted
    const ratio = avg === 0 ? 0 : last.volume / avg
    const matched = avg > 0 && ratio >= factor
    const prevMatched = state.matched === true
    const seeded = 'matched' in state
    const next = { ...state, matched, ratio, lastAt: now }

    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, volume: last.volume, avgVolume: Number(avg.toFixed(4)), ratio: Number(ratio.toFixed(2)), factor, time: last.time } }],
        logs
      }
    }
    logs.push(seeded ? `no edge (ratio=${ratio.toFixed(2)})` : 'seeded')
    return { state: next, signals: [], logs }
  }
}

const digest: ProcessorDef = {
  kind: 'digest',
  dataKind: 'candles',
  label: 'Data digest',
  description: 'Emit a snapshot signal every run (latest candle + window stats). No condition — a heartbeat feed for widgets.',
  params: '(none)',
  validate() { return null },
  run({ spec, candles, now }) {
    const last = candles[candles.length - 1]
    if (!last) return { state: {}, signals: [], logs: ['no candles'] }
    let hi = -Infinity
    let lo = Infinity
    for (const c of candles) { if (c.high > hi) hi = c.high; if (c.low < lo) lo = c.low }
    const first = candles[0]!
    const changePct = first.close === 0 ? 0 : ((last.close - first.close) / first.close) * 100
    return {
      state: { lastAt: now },
      signals: [{
        topic: spec.signal.topic,
        payload: {
          ...spec.signal.payload,
          symbol: spec.source.symbol,
          close: last.close,
          high: hi,
          low: lo,
          changePct: Number(changePct.toFixed(4)),
          candles: candles.length,
          time: last.time
        }
      }],
      logs: []
    }
  }
}

const newTrade: ProcessorDef = {
  kind: 'new-trade',
  dataKind: 'account',
  label: 'New-trade alert',
  description: 'Emit a signal when a new trade opens in a connected broker account (Tier 2, watch-only). Detects trades that appear since the last run.',
  params: '(none)',
  validate() { return null },
  run({ spec, trades, state, now }) {
    const open = trades ?? []
    const currentIds = open.map((t) => t.id)
    const next = { knownTradeIds: currentIds, lastAt: now }
    // First run seeds the known set without firing (existing trades aren't "new").
    if (!Array.isArray(state.knownTradeIds)) return { state: next, signals: [], logs: ['seeded'] }
    const known = new Set(state.knownTradeIds as string[])
    const fresh = open.filter((t) => !known.has(t.id))
    const signals = fresh.map((t) => ({
      topic: spec.signal.topic,
      payload: { ...spec.signal.payload, instrument: t.instrument, units: t.units, price: t.price, tradeId: t.id, openTime: t.openTime }
    }))
    return { state: next, signals, logs: signals.length ? [] : ['no new trades'] }
  }
}

const walletActivity: ProcessorDef = {
  kind: 'wallet-activity',
  dataKind: 'wallet',
  label: 'Wallet activity alert',
  description:
    'Emit a signal when a new transaction appears on a watched wallet address (EVM wallets, watch-only by public address).',
  params: '(none)',
  validate() { return null },
  run({ spec, wallet, state, now }) {
    const txs = wallet?.txs ?? []
    // Track a bounded window of seen ids — the fetch returns newest-first, so
    // anything not in the known set is genuinely new since the last sweep.
    const currentIds = txs.map((t) => t.id).slice(0, 100)
    const next = { knownTxIds: currentIds, lastAt: now }
    // First run seeds the known set without firing (history isn't "new").
    if (!Array.isArray(state.knownTxIds)) return { state: next, signals: [], logs: ['seeded'] }
    const known = new Set(state.knownTxIds as string[])
    const fresh = txs.filter((t) => !known.has(t.id))
    const signals = fresh.map((t) => ({
      topic: spec.signal.topic,
      payload: { ...spec.signal.payload, address: wallet?.address, txId: t.id, text: t.text, time: t.time }
    }))
    return { state: next, signals, logs: signals.length ? [] : ['no new transactions'] }
  }
}

const walletBalance: ProcessorDef = {
  kind: 'wallet-balance',
  dataKind: 'wallet',
  label: 'Wallet balance change',
  description:
    'Emit a signal when a watched wallet’s total USD value moves by at least N% from the last alerted level (watch-only by public address).',
  params: 'pct: number > 0 (percent move of total USD value since the last alert)',
  validate(p) {
    if (!isFiniteNum(p.pct) || p.pct <= 0) return 'pct must be a positive number'
    return null
  },
  run({ spec, wallet, state, now }) {
    const pct = spec.params.pct as number
    const nav = wallet?.nav ?? 0
    // Baseline-reset semantics (not edge-triggered): each alert re-anchors the
    // baseline, so the bot fires once per N% leg of a move, not on every sweep.
    const baseline = typeof state.baselineNav === 'number' ? state.baselineNav : null
    if (baseline === null || baseline <= 0) {
      // Seed (or re-seed after the wallet emptied) without firing.
      return { state: { baselineNav: nav, lastAt: now }, signals: [], logs: ['seeded'] }
    }
    const changePct = ((nav - baseline) / baseline) * 100
    if (Math.abs(changePct) >= pct) {
      return {
        state: { baselineNav: nav, lastAt: now },
        signals: [{
          topic: spec.signal.topic,
          payload: {
            ...spec.signal.payload,
            address: wallet?.address,
            nav: Number(nav.toFixed(2)),
            baseline: Number(baseline.toFixed(2)),
            changePct: Number(changePct.toFixed(4))
          }
        }],
        logs: []
      }
    }
    return { state: { baselineNav: baseline, lastAt: now }, signals: [], logs: [`no move (change=${changePct.toFixed(2)}%)`] }
  }
}

/** The processor catalog, keyed by kind. */
export const PROCESSORS: Record<ProcessorKind, ProcessorDef> = {
  threshold,
  change,
  crossover,
  rsi,
  'volume-spike': volumeSpike,
  digest,
  'new-trade': newTrade,
  'wallet-activity': walletActivity,
  'wallet-balance': walletBalance
}

// ── spec validation + dispatch ───────────────────────────────────────────────

export type ValidateResult =
  | { ok: true; spec: BotSpec }
  | { ok: false; error: string }

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const nonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0

/** Validate an untrusted spec (from the LLM or the client) before it can run.
 *  Returns the normalized spec or a human-readable error. Never throws. */
export function validateSpec(input: unknown): ValidateResult {
  if (!isObj(input)) return { ok: false, error: 'spec must be an object' }
  const proc = PROCESSORS[input.processor as ProcessorKind]
  if (!proc) return { ok: false, error: `unknown processor '${String(input.processor)}'` }

  const source = input.source
  if (!isObj(source)) return { ok: false, error: 'spec.source is required' }
  if (!nonEmptyStr(source.provider)) return { ok: false, error: 'source.provider is required' }

  // Account processors (Tier 2) reference a stored cloud connection; wallet
  // processors reference a keyless PUBLIC address; candle processors (Tier 1)
  // reference a keyless symbol + interval.
  const isAccount = proc.dataKind === 'account'
  const isWallet = proc.dataKind === 'wallet'
  let normalizedSource: BotSource
  if (isWallet) {
    if (!isWalletBotProvider(source.provider as string)) {
      return { ok: false, error: `source.provider '${String(source.provider)}' is not a watchable wallet venue` }
    }
    const provider = (source.provider as string).trim()
    if (proc.kind === 'wallet-activity' && provider === 'phantom') {
      return { ok: false, error: 'phantom has no keyless transaction feed — wallet-activity works with EVM wallets only' }
    }
    if (!nonEmptyStr(source.address)) return { ok: false, error: 'source.address is required for wallet processors' }
    const rawAddress = source.address.trim()
    if (provider === 'phantom') {
      // base58 pubkey — case-SENSITIVE, so it is never lowercased.
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawAddress)) {
        return { ok: false, error: 'source.address must be a base58 Solana address' }
      }
    } else if (!/^0x[0-9a-fA-F]{40}$/.test(rawAddress)) {
      return { ok: false, error: 'source.address must be a 0x… EVM address' }
    }
    const address = provider === 'phantom' ? rawAddress : rawAddress.toLowerCase()
    if (source.chain !== undefined && (typeof source.chain !== 'string' || !/^[a-z0-9_]{1,24}$/.test(source.chain.trim()))) {
      return { ok: false, error: 'source.chain must be a short chain key (e.g. ethereum, base)' }
    }
    normalizedSource = {
      provider,
      address,
      ...(nonEmptyStr(source.chain) ? { chain: source.chain.trim() } : {})
    }
  } else if (isAccount) {
    if (!isCloudAccountProvider(source.provider)) {
      return { ok: false, error: `source.provider '${source.provider}' can't be watched in the cloud` }
    }
    if (!nonEmptyStr(source.connectionId)) return { ok: false, error: 'source.connectionId is required for account processors' }
    normalizedSource = {
      provider: source.provider.trim(),
      connectionId: source.connectionId.trim(),
      ...(nonEmptyStr(source.account) ? { account: source.account.trim() } : {})
    }
  } else {
    if (!nonEmptyStr(source.symbol)) return { ok: false, error: 'source.symbol is required' }
    if (!nonEmptyStr(source.interval)) return { ok: false, error: 'source.interval is required' }
    if (source.limit !== undefined && (!isPosInt(source.limit) || source.limit > MAX_SOURCE_LIMIT)) {
      return { ok: false, error: `source.limit must be a positive integer <= ${MAX_SOURCE_LIMIT}` }
    }
    normalizedSource = {
      provider: source.provider.trim(),
      symbol: source.symbol.trim(),
      interval: source.interval.trim(),
      ...(source.limit !== undefined ? { limit: source.limit } : {})
    }
  }

  const signal = input.signal
  if (!isObj(signal) || !nonEmptyStr(signal.topic)) return { ok: false, error: 'signal.topic is required' }
  if (signal.payload !== undefined && !isObj(signal.payload)) return { ok: false, error: 'signal.payload must be an object' }

  const params = isObj(input.params) ? input.params : {}
  const paramErr = proc.validate(params)
  if (paramErr) return { ok: false, error: `params: ${paramErr}` }

  return {
    ok: true,
    spec: {
      processor: proc.kind,
      source: normalizedSource,
      params,
      signal: {
        topic: signal.topic.trim(),
        ...(signal.payload !== undefined ? { payload: signal.payload as Record<string, unknown> } : {})
      }
    }
  }
}

/** Run a validated spec's processor over the fetched candles + prior state.
 *  Pure: no I/O, no eval. The caller (server runtime) supplies
 *  candles/state/now (+ trades/wallet per dataKind) and persists the returned
 *  state + signals. */
export function runProcessor(
  spec: BotSpec,
  candles: Candle[],
  state: Record<string, unknown>,
  now: number,
  trades?: OpenTrade[],
  wallet?: WalletSnapshot
): ProcessorOutput {
  return PROCESSORS[spec.processor].run({ spec, candles, trades, wallet, state, now })
}
