// The bot contract — the cloud counterpart to the widget contract.
//
// A widget is `render(ctx)` executed in a sandboxed browser iframe. A server
// bot is a DECLARATIVE processor spec executed server-side on a schedule.
// It is deliberately NOT arbitrary code: the Cloudflare Workers runtime blocks
// eval()/new Function(), so Tier 1 runs only these bundled, parameterized
// processors over the user's keyless data and emits signals back to widgets.
// (Tier 2 — arbitrary run(ctx) code on Workers for Platforms — is future work.)
//
// This module is a DOM-free, dependency-free leaf: the server runtime, the codegen
// prompt, and the client editor all import it without cycles — mirroring how
// app/connectors/contract.ts is shared. Everything here is pure and unit-tested
// (test/bots/contract.test.ts); no I/O, no eval, no ambient state.

import type { Candle } from '~/connections/contract'
import { isCloudAccountProvider } from '~/bots/accountProviders'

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

/** A normalized open trade — the unit the new-trade (account) processor diffs on. */
export interface OpenTrade {
  id: string
  instrument: string
  /** Signed units (positive long, negative short). */
  units: number
  price: number
  openTime: string
  unrealizedPL: number
}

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

/** Where a bot's signals go: `notify` = the user's alert inbox (+ push/email
 *  later); `bus` = broadcast to widgets; `webhook` = POSTed to a URL the user
 *  names (Discord/Slack/Telegram webhooks, their own server); `db` = appended as
 *  rows to one of the user's connected databases. A bot fans each signal to a SET
 *  of these (deliver to the inbox AND widgets at once). Delivery is bot config,
 *  not part of the processor logic, so it lives outside BotSpec. */
export type Delivery = 'notify' | 'bus' | 'webhook' | 'db'

/** Every selectable delivery target, in canonical display order. Normalization
 *  keys off this so a stored set always renders/serializes the same way. */
export const DELIVERIES: readonly Delivery[] = ['notify', 'bus', 'webhook', 'db']

/** The sensible default for a processor: condition processors are alerts (notify);
 *  a digest is a steady data feed for widgets (bus). The user can override. */
export function defaultDeliveryFor(kind: ProcessorKind): Delivery {
  return kind === 'digest' ? 'bus' : 'notify'
}

/** The default delivery SET for a freshly-picked processor — one sensible target
 *  the user can extend by wiring more outputs in the hub. */
export function defaultDeliveriesFor(kind: ProcessorKind): Delivery[] {
  return [defaultDeliveryFor(kind)]
}

/** Coerce an untrusted delivery value — a legacy single string (rows created
 *  before multi-output), an array, or junk — into a valid, de-duped, non-empty
 *  set ordered by DELIVERIES. Falls back to ['notify'] so a bot always keeps at
 *  least one reachable output. */
export function normalizeDeliveries(input: unknown): Delivery[] {
  const raw = Array.isArray(input) ? input : input == null ? [] : [input]
  const out = DELIVERIES.filter((d) => raw.includes(d))
  return out.length ? out : ['notify']
}

// ── database sink (the `db` delivery target) ─────────────────────────────────
//
// Where `db`-delivered signals land: a table in one of the user's connected
// databases, reached through a stored cloud connection (bot_connections). Like
// `delivery` itself this is bot config, not processor logic, so it lives beside
// the delivery set rather than inside BotSpec.

/** The destination of a bot's `db` delivery. */
export interface BotDbSink {
  /** The stored cloud database connection to write through (bot_connections id). */
  connectionId: string
  /** Destination table, optionally qualified (`schema.table` / `database.table`). */
  table: string
}

/** Postgres' identifier ceiling; ClickHouse's is far higher, so this bounds both. */
export const SINK_IDENT_MAX = 63

/** A bare, unquoted SQL identifier. Deliberately narrow: no quotes, no dots, no
 *  whitespace, no operators — so a validated part can be quoted and interpolated
 *  into an INSERT with nothing left to escape. */
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_$]*$/

/** Split a user-supplied table reference into validated identifier parts, or null
 *  if it isn't one. Accepts `table` or `qualifier.table` — nothing deeper, and
 *  nothing that isn't a plain identifier.
 *
 *  This is the ONLY thing standing between bot config and a table name spliced
 *  into SQL (a table can't be a bind parameter), so it rejects rather than
 *  sanitizes: anything it doesn't fully recognize never reaches a database. */
export function parseSinkTable(raw: unknown): string[] | null {
  if (typeof raw !== 'string') return null
  const parts = raw.trim().split('.')
  if (parts.length < 1 || parts.length > 2) return null
  for (const p of parts) {
    if (!p || p.length > SINK_IDENT_MAX || !IDENT_RE.test(p)) return null
  }
  return parts
}

/** Coerce an untrusted stored value into a valid sink, or null. A bot whose sink
 *  fails to parse simply has no `db` target — the runner logs it and the other
 *  deliveries still land. */
export function normalizeDbSink(input: unknown): BotDbSink | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>
  const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : ''
  const table = typeof raw.table === 'string' ? raw.table.trim() : ''
  if (!connectionId || !parseSinkTable(table)) return null
  return { connectionId, table }
}

/** The columns a bot writes, in order. Fixed on purpose: the user creates the
 *  table (we never issue DDL), so the shape has to be knowable up front — it's
 *  what `sinkTableDdl` hands them to run. */
export const SINK_COLUMNS = ['bot_id', 'topic', 'fired_at', 'payload'] as const

/** One row appended per emitted signal. */
export interface SinkRow {
  bot_id: string
  topic: string
  /** ISO-8601 UTC instant the signal fired. */
  fired_at: string
  /** The signal payload, serialized (jsonb in Postgres, a JSON String in ClickHouse). */
  payload: string
}

/** The CREATE TABLE the user runs before wiring this sink, per database. Shown in
 *  the builder so "create the table yourself" isn't a guessing game. */
export function sinkTableDdl(providerId: string, table: string): string {
  const name = parseSinkTable(table) ? table : 'bot_signals'
  if (providerId === 'clickhouse') {
    return `CREATE TABLE ${name} (\n`
      + `  bot_id   String,\n`
      + `  topic    String,\n`
      + `  fired_at DateTime64(3, 'UTC'),\n`
      + `  payload  String\n`
      + `) ENGINE = MergeTree\nORDER BY (bot_id, fired_at)`
  }
  return `create table ${name} (\n`
    + `  bot_id   uuid        not null,\n`
    + `  topic    text        not null,\n`
    + `  fired_at timestamptz not null,\n`
    + `  payload  jsonb       not null\n`
    + `);`
}

// ── webhook sink (the `webhook` delivery target) ─────────────────────────────
//
// Where `webhook`-delivered signals land: an HTTPS endpoint the user names. Like
// the db sink this is bot config, validated on BOTH sides — the client refuses to
// wire the output without a valid URL, and the server re-checks before every POST
// (the stored value is untrusted).

/** The destination of a bot's `webhook` delivery. */
export interface BotWebhookSink {
  /** HTTPS endpoint each signal is POSTed to as JSON. */
  url: string
}

/** Hosts a bot webhook may never target: the loopback/link-local/private space.
 *  The runner executes on shared infrastructure, so a user-supplied URL must not
 *  be able to probe it (SSRF). Hostname checks only — a DNS name that RESOLVES
 *  privately is the platform's egress policy to stop; this rejects the cheap ones. */
const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|.*\.(local|internal))$/i

/** Parse a user-supplied webhook URL, or null if it isn't an acceptable target:
 *  https only, a real absolute URL, no credentials, no private/loopback host. */
export function parseWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return null
  let url: URL
  try { url = new URL(trimmed) } catch { return null }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  if (PRIVATE_HOST_RE.test(url.hostname)) return null
  return url.toString()
}

/** Coerce an untrusted stored value into a valid webhook sink, or null. A bot
 *  whose sink fails to parse simply has no `webhook` target — the runner logs it
 *  and the other deliveries still land. */
export function normalizeWebhookSink(input: unknown): BotWebhookSink | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const url = parseWebhookUrl((input as Record<string, unknown>).url)
  return url ? { url } : null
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

// ── scheduling ───────────────────────────────────────────────────────────────

const INTERVAL_UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 }

/** Parse a v1 interval schedule ('1m' '15m' '1h' '4h' '1d') to milliseconds, or
 *  null if malformed. (Full cron is a later addition; the Nitro sweep granularity
 *  is the effective floor.) */
export function scheduleToMs(schedule: string): number | null {
  const m = /^(\d+)\s*([mhd])$/.exec(schedule.trim())
  if (!m) return null
  const n = Number(m[1])
  const unit = INTERVAL_UNITS[m[2]!]
  if (!n || !unit) return null
  return n * unit
}
