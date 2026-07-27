// The visual bot builder model — a UI-facing layer over the executable BotSpec
// (app/bots/contract.ts). A bot is a small pipeline: a data SOURCE and a TRIGGER
// (heartbeat) feed the PROCESSOR (the bot), which emits a SIGNAL to a DELIVERY
// target. The hub renders that as a graph with the bot centered, inputs on the left
// and outputs on the right. This module is the pure, DOM-free glue: node layout,
// edge activation, per-processor param schemas, and BotBuilder <-> BotSpec mapping.
// Kept side-effect-free and unit-tested (test/bots/builder.test.ts).

import {
  PROCESSORS,
  DELIVERIES,
  defaultDeliveriesFor,
  isWalletBotProvider,
  normalizeDbSink,
  normalizeDeliveries,
  normalizeWebhookSink,
  parseSinkTable,
  parseWebhookUrl,
  type ProcessorKind,
  type BotSpec,
  type BotSource,
  type BotDbSink,
  type BotWebhookSink,
  type Delivery
} from '~/bots/contract'

// ── hub layout (0–100 space; x/y are percentages of the hub box) ────────────────

export type BotNodeId = 'source' | 'trigger' | 'processor' | 'out-notify' | 'out-bus' | 'out-webhook' | 'out-db'
export type BotNodeGroup = 'input' | 'processor' | 'output'

export interface HubNodeDef {
  id: BotNodeId
  group: BotNodeGroup
  icon: string
  x: number
  y: number
  /** Output not yet executable — shown, but can't be selected as the delivery. */
  comingSoon?: boolean
}

/** Node positions on a radial orbit (0–100 square space): the bot sits in the
 *  center, its inputs orbit on the LEFT arc and its outputs on the RIGHT arc, all
 *  ~equidistant from center so they land on the hub's dashed orbit ring (r≈36). */
export const HUB_LAYOUT: HubNodeDef[] = [
  { id: 'source', group: 'input', icon: 'i-lucide-chart-candlestick', x: 24, y: 20 },
  { id: 'trigger', group: 'input', icon: 'i-lucide-timer', x: 24, y: 80 },
  { id: 'processor', group: 'processor', icon: 'i-lucide-bot', x: 50, y: 50 },
  { id: 'out-notify', group: 'output', icon: 'i-lucide-bell', x: 73.5, y: 17.6 },
  { id: 'out-bus', group: 'output', icon: 'i-lucide-layout-dashboard', x: 88, y: 37.6 },
  { id: 'out-webhook', group: 'output', icon: 'i-lucide-webhook', x: 88, y: 62.4 },
  { id: 'out-db', group: 'output', icon: 'i-lucide-database', x: 73.5, y: 82.4 }
]

/** Radius of the dashed orbit guide ring (0–100 space) the orbit nodes sit on. */
export const HUB_ORBIT_RADIUS = 40

export interface HubEdge {
  id: string
  from: BotNodeId
  to: BotNodeId
  active: boolean
}

/** Which connectors light up: both inputs always feed the bot; the bot feeds EACH
 *  wired delivery target (a bot can fan to several at once). */
export function hubEdges(deliveries: Delivery[]): HubEdge[] {
  return [
    { id: 'e-source', from: 'source', to: 'processor', active: true },
    { id: 'e-trigger', from: 'trigger', to: 'processor', active: true },
    { id: 'e-notify', from: 'processor', to: 'out-notify', active: deliveries.includes('notify') },
    { id: 'e-bus', from: 'processor', to: 'out-bus', active: deliveries.includes('bus') },
    { id: 'e-webhook', from: 'processor', to: 'out-webhook', active: deliveries.includes('webhook') },
    { id: 'e-db', from: 'processor', to: 'out-db', active: deliveries.includes('db') }
  ]
}

/** The delivery target an output node maps to (null for a non-delivery node). */
export function deliveryForNode(id: BotNodeId): Delivery | null {
  if (id === 'out-notify') return 'notify'
  if (id === 'out-bus') return 'bus'
  if (id === 'out-webhook') return 'webhook'
  if (id === 'out-db') return 'db'
  return null
}

/** Toggle a delivery target in/out of the set, keeping DELIVERIES order and never
 *  returning an empty set — un-wiring the last output is a no-op (a bot must keep
 *  at least one place to send its signals). Returns a new array. */
export function toggleDelivery(current: Delivery[], d: Delivery): Delivery[] {
  const next = current.includes(d) ? current.filter((x) => x !== d) : [...current, d]
  return next.length ? DELIVERIES.filter((x) => next.includes(x)) : current
}

// ── processor catalog (icons + param schemas for the config drawer) ─────────────

export const PROCESSOR_ICON: Record<ProcessorKind, string> = {
  threshold: 'i-lucide-gauge',
  change: 'i-lucide-percent',
  crossover: 'i-lucide-git-fork',
  rsi: 'i-lucide-activity',
  'volume-spike': 'i-lucide-bar-chart-3',
  digest: 'i-lucide-newspaper',
  'new-trade': 'i-lucide-briefcase',
  'wallet-activity': 'i-lucide-wallet',
  'wallet-balance': 'i-lucide-wallet-cards'
}

/** Processors in menu order. */
export const PROCESSOR_KINDS: ProcessorKind[] = ['threshold', 'change', 'crossover', 'rsi', 'volume-spike', 'digest', 'new-trade', 'wallet-activity', 'wallet-balance']

export interface ParamField {
  key: string
  type: 'select' | 'number'
  options?: readonly string[]
  default: number | string
  min?: number
}

/** Structured param editors per processor — mirror each processor's `validate()`
 *  so a builder-made spec always passes validateSpec. Empty = no params. */
export const PROCESSOR_PARAMS: Record<ProcessorKind, ParamField[]> = {
  threshold: [
    { key: 'field', type: 'select', options: ['open', 'high', 'low', 'close'], default: 'close' },
    { key: 'op', type: 'select', options: ['gt', 'lt', 'gte', 'lte'], default: 'gt' },
    { key: 'value', type: 'number', default: 0 }
  ],
  change: [
    { key: 'lookback', type: 'number', default: 12, min: 1 },
    { key: 'pct', type: 'number', default: 5, min: 0 },
    { key: 'direction', type: 'select', options: ['up', 'down', 'both'], default: 'both' }
  ],
  crossover: [
    { key: 'fast', type: 'number', default: 9, min: 1 },
    { key: 'slow', type: 'number', default: 21, min: 1 }
  ],
  rsi: [
    { key: 'period', type: 'number', default: 14, min: 2 },
    { key: 'level', type: 'number', default: 30, min: 0 },
    { key: 'direction', type: 'select', options: ['below', 'above'], default: 'below' }
  ],
  'volume-spike': [
    { key: 'lookback', type: 'number', default: 24, min: 1 },
    { key: 'factor', type: 'number', default: 3, min: 1 }
  ],
  digest: [],
  'new-trade': [],
  'wallet-activity': [],
  'wallet-balance': [
    { key: 'pct', type: 'number', default: 5, min: 0 }
  ]
}

/** Human-friendly symbols for threshold operators (avoids i18n for terse tokens). */
export const OP_SYMBOL: Record<string, string> = { gt: '>', lt: '<', gte: '≥', lte: '≤' }

export function isAccountProcessor(kind: ProcessorKind): boolean {
  return PROCESSORS[kind].dataKind === 'account'
}

export function isWalletProcessor(kind: ProcessorKind): boolean {
  return PROCESSORS[kind].dataKind === 'wallet'
}

/** Default param values for a processor kind. */
export function defaultParams(kind: ProcessorKind): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of PROCESSOR_PARAMS[kind]) out[f.key] = f.default
  return out
}

// ── the working draft ───────────────────────────────────────────────────────────

/** The editable working bot — a flat, UI-friendly view of a BotSpec + its bot-level
 *  config (title / schedule / delivery). `id` is null for a new bot, set when
 *  editing an existing one. */
export interface BotBuilder {
  id: string | null
  title: string
  processor: ProcessorKind
  source: BotSource
  params: Record<string, unknown>
  /** Signal topic emitted to subscribers (`bot:<id>` namespace). */
  topic: string
  /** Heartbeat cadence ('5m' '15m' '1h' '4h' '1d'). */
  schedule: string
  /** Where the bot fans its signals — one or more outputs (inbox / widgets / webhook / database). */
  delivery: Delivery[]
  /** Destination for `db` delivery. Null until the user picks one; required before
   *  a bot with `db` wired can be saved (the column has the matching constraint). */
  dbSink: BotDbSink | null
  /** Destination for `webhook` delivery. Null until the user names a URL; required
   *  before a bot with `webhook` wired can be saved (matching column constraint). */
  webhookSink: BotWebhookSink | null
}

/** Why a draft can't be saved yet, as a `bots.*` i18n leaf — or null when it can.
 *  Only covers what validateSpec can't see: the spec knows nothing about delivery,
 *  so the sink invariants (wired output ⇒ a complete destination) are checked here. */
export function deliveryConfigError(b: BotBuilder): string | null {
  if (b.delivery.includes('db')) {
    if (!b.dbSink?.connectionId) return 'dbSinkNoConnection'
    if (!parseSinkTable(b.dbSink.table)) return 'dbSinkBadTable'
  }
  if (b.delivery.includes('webhook') && !parseWebhookUrl(b.webhookSink?.url)) {
    return 'webhookSinkBadUrl'
  }
  return null
}

// Plain string[] (not `as const`) so <USelect> infers a string model-value.
export const SCHEDULES: string[] = ['5m', '15m', '1h', '4h', '1d']
export const INTERVALS: string[] = ['1m', '5m', '15m', '1h', '4h', '1d']

/** A blank candle-based threshold bot — the sensible starting point. */
export function emptyBuilder(): BotBuilder {
  return {
    id: null,
    title: '',
    processor: 'threshold',
    source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
    params: defaultParams('threshold'),
    topic: 'alert',
    schedule: '15m',
    delivery: defaultDeliveriesFor('threshold'),
    dbSink: null,
    webhookSink: null
  }
}

/** Switch the processor kind, resetting params to defaults and adjusting the source
 *  shape when crossing the candles↔account↔wallet boundaries. Returns a new builder. */
export function withProcessor(b: BotBuilder, kind: ProcessorKind): BotBuilder {
  const account = isAccountProcessor(kind)
  const wallet = isWalletProcessor(kind)
  const source: BotSource = wallet
    ? { provider: isWalletBotProvider(b.source.provider) ? b.source.provider : 'metamask', address: b.source.address ?? '', chain: b.source.chain ?? 'ethereum' }
    : account
      ? { provider: 'oanda', connectionId: b.source.connectionId ?? '', account: b.source.account }
      : { provider: 'binance', symbol: b.source.symbol ?? 'BTCUSDT', interval: b.source.interval ?? '1h' }
  return { ...b, processor: kind, params: defaultParams(kind), source, delivery: defaultDeliveriesFor(kind) }
}

/** Map the working draft to the executable BotSpec. The draft is usually a Vue
 *  reactive proxy, so clone source/params to plain objects before they cross into
 *  validation / persistence. */
export function builderToSpec(b: BotBuilder): BotSpec {
  return {
    processor: b.processor,
    source: { ...b.source },
    params: JSON.parse(JSON.stringify(b.params ?? {})),
    signal: { topic: b.topic.trim() || 'alert' }
  }
}

/** Load an existing saved bot row back into the working draft for editing. Accepts
 *  a legacy single-string delivery or the current string[] set (normalized). */
export function rowToBuilder(row: {
  id: string
  title: string
  schedule: string
  delivery: string | string[]
  spec: unknown
  db_sink?: unknown
  webhook_sink?: unknown
}): BotBuilder {
  const spec = row.spec as BotSpec
  return {
    id: row.id,
    title: row.title,
    processor: spec.processor,
    source: spec.source,
    params: spec.params ?? {},
    topic: spec.signal?.topic ?? 'alert',
    schedule: row.schedule || '15m',
    delivery: normalizeDeliveries(row.delivery),
    dbSink: normalizeDbSink(row.db_sink),
    webhookSink: normalizeWebhookSink(row.webhook_sink)
  }
}

/** One-line summary of the source (for the node badge + list rows). */
export function sourceSummary(source: BotSource): string {
  if (source.address) return `${source.provider} · ${shortWalletAddress(source.address)}`
  if (source.connectionId) return `${source.provider} · account`
  return `${source.provider} · ${source.symbol ?? '—'} · ${source.interval ?? '—'}`
}

/** 0x1234…abcd — local (this module stays a dependency-light leaf). */
export function shortWalletAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}
