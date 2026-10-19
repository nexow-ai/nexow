// The connection DATABASE sink: append emitted signals as rows to a table in one
// of the user's own connected databases (a bot's 'db' delivery; a widget
// backend's `ctx.connections.sinkInsert`).
//
// WHY THIS IS NOT THE WIDGET QUERY PATH. /api/connections/{postgres,clickhouse}
// are the authoritative READ-ONLY boundary: the SQL arriving there originates in
// untrusted, AI-generated widget code, so those routes reject anything that isn't
// a single read statement AND open the session read-only. That guard is not
// relaxed here, and this module is not reachable from a widget or from any
// client-callable route — it runs only inside the bot runner / backend host, on
// the server, with credentials the runner just decrypted.
//
// The carve-out is narrow by construction rather than by policy:
//   * The SQL is built HERE, from a fixed column list. No caller supplies SQL.
//   * The only caller-influenced fragment is the table name — which cannot be a
//     bind parameter — so it passes parseSinkTable (a strict identifier allow-list
//     that rejects rather than escapes) before being quoted into the statement.
//   * Every value is bound: parameters for Postgres, a JSONEachRow body for
//     ClickHouse. Signal payloads never reach the SQL text.
//
// The destination host comes from the user's own stored connection and is reached
// directly, private addresses included — the same trust model (and the same reason)
// as the widget query proxies and the Tier-2 account fetch: it is their database,
// and the point is to reach it. clickhouseBaseUrl still rejects non-http(s) schemes.
//
// The pure parts (identifier quoting, statement building, row mapping) are split
// out and unit-tested; only writeSinkRows touches the network.

import { Client } from 'pg'
import { parseSinkTable, SINK_COLUMNS, type SinkRow } from '~/bots/contract'
import type { EmittedSignal } from '~/widgets/apps/processors'
import { parsePgPort, pgError, pgSslConfig } from '../postgres'
import { clickhouseBaseUrl, clickhouseError } from '../clickhouse'

/** Bound one run's write, so a pathological processor can't stream unbounded rows
 *  into the user's database (and blow the statement/body size along the way). */
export const MAX_SINK_ROWS = 500

const STATEMENT_TIMEOUT_MS = 15_000
const CONNECT_TIMEOUT_MS = 10_000

// ── pure: statement building ─────────────────────────────────────────────────

export type SinkDialect = 'pg' | 'clickhouse'

/** Quote one identifier part. parseSinkTable has already guaranteed the part
 *  contains no quote character, so wrapping is sufficient — there is nothing left
 *  to escape, and anything that would have needed escaping never got this far. */
export function quoteIdent(part: string, dialect: SinkDialect): string {
  return dialect === 'clickhouse' ? `\`${part}\`` : `"${part}"`
}

/** Render validated identifier parts as a qualified, quoted table reference. */
export function qualifiedTable(parts: string[], dialect: SinkDialect): string {
  return parts.map((p) => quoteIdent(p, dialect)).join('.')
}

/** Validate a table reference for a dialect, or throw a message the run log can
 *  carry back to the user. */
export function sinkTableParts(table: string): string[] {
  const parts = parseSinkTable(table)
  if (!parts) {
    throw new Error(
      `'${table}' is not a valid table name — use letters, digits and underscores, `
      + 'optionally qualified as schema.table'
    )
  }
  return parts
}

/** Build the multi-row parameterized INSERT for Postgres. Values are bound
 *  ($1…$N) in SINK_COLUMNS order; the parameters are intentionally left untyped so
 *  Postgres infers each one from the target column — which lets bot_id land in a
 *  `uuid` column and payload in `jsonb` without the caller declaring the schema. */
export function buildPgInsert(parts: string[], rowCount: number): string {
  const cols = SINK_COLUMNS.map((c) => quoteIdent(c, 'pg')).join(', ')
  const tuples: string[] = []
  for (let r = 0; r < rowCount; r++) {
    const placeholders = SINK_COLUMNS.map((_, c) => `$${r * SINK_COLUMNS.length + c + 1}`)
    tuples.push(`(${placeholders.join(', ')})`)
  }
  return `insert into ${qualifiedTable(parts, 'pg')} (${cols}) values ${tuples.join(', ')}`
}

/** Flatten rows into the bind-parameter list matching buildPgInsert's placeholders. */
export function pgInsertValues(rows: SinkRow[]): unknown[] {
  return rows.flatMap((row) => SINK_COLUMNS.map((c) => row[c]))
}

/** The ClickHouse JSONEachRow body: one JSON object per line, columns by name. */
export function clickhouseInsertBody(rows: SinkRow[]): string {
  return rows.map((r) => JSON.stringify(r)).join('\n')
}

/** Map emitted signals to sink rows. `firedAt` is the run's logical timestamp, so
 *  every row from one run shares an instant (and the runner stays deterministic). */
export function toSinkRows(botId: string, signals: EmittedSignal[], firedAt: string): SinkRow[] {
  return signals.slice(0, MAX_SINK_ROWS).map((s) => ({
    bot_id: botId,
    topic: s.topic,
    fired_at: firedAt,
    payload: JSON.stringify(s.payload ?? {})
  }))
}

// ── network: the two writers ─────────────────────────────────────────────────

async function writePostgres(credentials: Record<string, string>, parts: string[], rows: SinkRow[]): Promise<void> {
  const host = (credentials.host ?? '').trim()
  const database = (credentials.database ?? '').trim()
  if (!host) throw new Error('This PostgreSQL connection has no host')
  if (!database) throw new Error('This PostgreSQL connection has no database')

  const client = new Client({
    host,
    port: parsePgPort(credentials.port),
    database,
    user: (credentials.user ?? '').trim() || 'postgres',
    password: credentials.apiKey ?? '',
    ssl: pgSslConfig(credentials.sslmode),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: STATEMENT_TIMEOUT_MS,
    application_name: 'nexow-bot-sink'
    // No default_transaction_read_only here — unlike the widget query proxy this
    // session exists to write. It writes exactly one statement, built above.
  })

  try {
    await client.connect()
    await client.query(buildPgInsert(parts, rows.length), pgInsertValues(rows))
  } catch (err) {
    throw new Error(pgError(err).statusMessage)
  } finally {
    await client.end().catch(() => {})
  }
}

async function writeClickhouse(credentials: Record<string, string>, parts: string[], rows: SinkRow[]): Promise<void> {
  const origin = clickhouseBaseUrl(credentials.baseUrl)
  const params = new URLSearchParams({
    query: `INSERT INTO ${qualifiedTable(parts, 'clickhouse')} FORMAT JSONEachRow`,
    // fired_at crosses as ISO-8601; best_effort is what teaches DateTime64 to parse it.
    date_time_input_format: 'best_effort',
    max_execution_time: '30'
  })
  const database = (credentials.database ?? '').trim()
  if (database) params.set('database', database)

  try {
    await $fetch<unknown>(`${origin}/?${params.toString()}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-ndjson',
        'X-ClickHouse-User': (credentials.username ?? '').trim() || 'default',
        'X-ClickHouse-Key': credentials.apiKey ?? ''
      },
      body: clickhouseInsertBody(rows)
    })
  } catch (err) {
    throw new Error(clickhouseError(err).statusMessage)
  }
}

/** Append `rows` to the sink table. Throws with a human-readable message the run
 *  log can carry; never throws the raw driver error. */
export async function writeSinkRows(opts: {
  providerId: string
  credentials: Record<string, string>
  table: string
  rows: SinkRow[]
}): Promise<number> {
  if (!opts.rows.length) return 0
  const parts = sinkTableParts(opts.table)
  const rows = opts.rows.slice(0, MAX_SINK_ROWS)

  if (opts.providerId === 'postgres') await writePostgres(opts.credentials, parts, rows)
  else if (opts.providerId === 'clickhouse') await writeClickhouse(opts.credentials, parts, rows)
  else throw new Error(`'${opts.providerId}' can't be used as a database sink`)

  return rows.length
}
