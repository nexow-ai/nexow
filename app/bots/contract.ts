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
export type ProcessorKind = 'threshold' | 'change' | 'crossover' | 'digest' | 'new-trade'

/** What data a processor operates on: keyless `candles` (Tier 1), or a keyed
 *  `account` snapshot (Tier 2 — needs a stored cloud connection). The executor
 *  fetches the right one from a processor's `dataKind`. */
export type ProcessorDataKind = 'candles' | 'account'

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
 *  account processors set connectionId (the stored cloud broker to watch). */
export interface BotSource {
  /** Connected venue id, e.g. 'binance' (candles) or 'oanda' (account). */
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

/** The processor catalog, keyed by kind. */
export const PROCESSORS: Record<ProcessorKind, ProcessorDef> = {
  threshold,
  change,
  crossover,
  digest,
  'new-trade': newTrade
}

/** Where a bot's signals go: `notify` = the user's alert inbox (+ push/email
 *  later); `bus` = broadcast to widgets; `db` = appended as rows to one of the
 *  user's connected databases. A bot fans each signal to a SET of these (deliver
 *  to the inbox AND widgets at once). Delivery is bot config, not part of
 *  the processor logic, so it lives outside BotSpec. */
export type Delivery = 'notify' | 'bus' | 'db'

/** Every selectable delivery target, in canonical display order. Normalization
 *  keys off this so a stored set always renders/serializes the same way. */
export const DELIVERIES: readonly Delivery[] = ['notify', 'bus', 'db']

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

  // Account processors (Tier 2) reference a stored cloud connection; candle
  // processors (Tier 1) reference a keyless symbol + interval.
  const isAccount = proc.dataKind === 'account'
  let normalizedSource: BotSource
  if (isAccount) {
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
 *  Pure: no I/O, no eval. The caller (server runtime) supplies candles/state/now
 *  and persists the returned state + signals. */
export function runProcessor(
  spec: BotSpec,
  candles: Candle[],
  state: Record<string, unknown>,
  now: number,
  trades?: OpenTrade[]
): ProcessorOutput {
  return PROCESSORS[spec.processor].run({ spec, candles, trades, state, now })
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
