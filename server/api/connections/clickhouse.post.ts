// ClickHouse HTTP-interface proxy. ClickHouse databases are reached over their
// HTTP endpoint (default port 8123 / 8443 on ClickHouse Cloud): a query is POSTed
// as the request body, credentials ride in X-ClickHouse-User / X-ClickHouse-Key
// headers, and per-request settings go on the query string.
//
// Why proxy-only (no browser-direct): self-hosted ClickHouse sends no CORS headers
// for our origin, and routing here keeps the DB password off the wire to anyone but
// the user's database. Credentials transit this route but are never persisted.
//
// SAFETY: this is the authoritative read-only boundary. The SQL originates in
// untrusted (AI-generated) widget code, so we (1) reject anything that isn't a
// single read-only statement (isReadOnlySql) and (2) send readonly=2 — which lets
// ClickHouse still cap the result but forbids INSERT/ALTER/CREATE/DROP and any
// attempt to change `readonly` itself.

import { clickhouseBaseUrl, clickhouseError, isReadOnlySql } from '../../utils/clickhouse'
import { isRefusedDbHost, PRIVATE_DB_HOST_MESSAGE } from '../../utils/net/privateHost'

interface ClickhouseProxyBody {
  baseUrl?: string
  username?: string
  password?: string
  /** Default database/schema for unqualified table names. */
  database?: string
  sql?: string
  /** Row cap; clamped to a safe maximum. */
  limit?: number
}

/** Hard ceiling on rows returned to a widget, regardless of the requested limit. */
const MAX_ROWS = 50_000

export default defineEventHandler(async (event) => {
  const body = await readBody<ClickhouseProxyBody>(event)
  const sql = (body?.sql ?? '').trim()
  const username = (body?.username ?? '').trim() || 'default'
  const password = body?.password ?? ''
  const database = (body?.database ?? '').trim()

  if (!sql) {
    throw createError({ statusCode: 400, statusMessage: 'A SQL query is required' })
  }
  if (!isReadOnlySql(sql)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Only read-only queries are allowed (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN)'
    })
  }

  let origin: string
  try {
    origin = clickhouseBaseUrl(body?.baseUrl)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }
  if (isRefusedDbHost(new URL(origin).hostname)) {
    throw createError({ statusCode: 400, statusMessage: PRIVATE_DB_HOST_MESSAGE })
  }

  const rows = Math.min(Math.max(Math.floor(body?.limit ?? MAX_ROWS) || MAX_ROWS, 1), MAX_ROWS)
  const params = new URLSearchParams({
    default_format: 'JSON',
    // readonly=2 forbids writes/DDL but still lets us cap the result set below.
    readonly: '2',
    max_result_rows: String(rows),
    result_overflow_mode: 'break',
    max_execution_time: '30'
  })
  if (database) params.set('database', database)

  const headers: Record<string, string> = {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-ClickHouse-User': username,
    'X-ClickHouse-Key': password
  }

  try {
    return await $fetch<unknown>(`${origin}/?${params.toString()}`, {
      method: 'POST',
      headers,
      body: sql
    })
  } catch (err: unknown) {
    const { statusCode, statusMessage } = clickhouseError(err)
    throw createError({ statusCode, statusMessage })
  }
})
