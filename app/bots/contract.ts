// The bot contract — the cloud counterpart to the widget contract.
//
// A widget is `render(ctx)` executed in a sandboxed browser iframe. A server
// bot is a DECLARATIVE processor spec executed server-side on a schedule.
// It is deliberately NOT arbitrary code: the Cloudflare Workers runtime blocks
// eval()/new Function(), so Tier 1 runs only bundled, parameterized processors
// over the user's keyless data and emits signals back to widgets.
//
// The processor catalog itself (PROCESSORS, validateSpec, runProcessor and the
// types they need) now lives in ~/widgets/apps/processors — the `@nexow/processors`
// library a widget backend imports — and is re-exported here unchanged so every
// bot importer keeps working. OpenTrade lives in ~/connections/contract. What
// remains here is bot CONFIG: delivery targets, the db/webhook sinks and the
// schedule grammar. DOM-free, dependency-free; unit-tested in
// test/widgets/apps/processors.test.ts.

export {
  CLOUD_ACCOUNT_PROVIDER_IDS,
  isCloudAccountProvider,
  WALLET_BOT_EVM_PROVIDERS,
  WALLET_BOT_PROVIDERS,
  isWalletBotProvider,
  MAX_SOURCE_LIMIT,
  PROCESSORS,
  rsiValue,
  validateSpec,
  runProcessor
} from '~/widgets/apps/processors'
export type {
  CloudAccountProvider,
  ProcessorKind,
  ProcessorDataKind,
  BotSource,
  WalletTxBrief,
  WalletSnapshot,
  BotSignalSpec,
  BotSpec,
  EmittedSignal,
  ProcessorInput,
  ProcessorOutput,
  ProcessorDef,
  ValidateResult
} from '~/widgets/apps/processors'
export type { OpenTrade } from '~/connections/contract'

import type { ProcessorKind } from '~/widgets/apps/processors'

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

// ── scheduling ───────────────────────────────────────────────────────────────
// The interval grammar moved with the app manifest (jobs.<name>.schedule); bots keep
// reading it from here until the panel goes.
export { scheduleToMs } from '~/widgets/apps/manifest'
