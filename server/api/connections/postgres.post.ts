// PostgreSQL wire-protocol proxy. Unlike the HTTP-interface databases (ClickHouse),
// Postgres speaks a binary protocol over a raw TCP socket — unreachable from a
// browser — so this route uses the `pg` driver to connect on the client's behalf.
// Credentials transit this route but are never persisted server-side.
//
// SAFETY: this is the authoritative read-only boundary. The SQL originates in
// untrusted (AI-generated) widget code, so we (1) reject anything that isn't a
// single read-only statement (isReadOnlySql) and (2) open the session with
// `default_transaction_read_only=on`, which makes Postgres itself reject any write
// that slips past the lexical guard. A statement timeout and a row cap bound
// runaway queries. The SQL guard, port/ssl mappers and result normalizer live in
// server/utils/postgres.ts (pure + unit-tested).

import { Client } from 'pg'
import { PG_MAX_ROWS, isReadOnlyPgSql, mapPgResult, parsePgPort, pgError, pgSslConfig } from '../../utils/postgres'
import { isRefusedDbHost, PRIVATE_DB_HOST_MESSAGE } from '../../utils/net/privateHost'

interface PostgresProxyBody {
  host?: string
  port?: string | number
  database?: string
  user?: string
  password?: string
  /** 'disable' (default) | 'require' | 'verify-full'. */
  sslmode?: string
  sql?: string
  /** Row cap; clamped to MAX_ROWS. */
  limit?: number
}

/** Bound a runaway query and the initial TCP connect. */
const STATEMENT_TIMEOUT_MS = 15_000
const CONNECT_TIMEOUT_MS = 10_000

export default defineEventHandler(async (event) => {
  const body = await readBody<PostgresProxyBody>(event)
  const sql = (body?.sql ?? '').trim()
  const host = (body?.host ?? '').trim()
  const database = (body?.database ?? '').trim()
  const user = (body?.user ?? '').trim() || 'postgres'
  const password = body?.password ?? ''

  if (!host) throw createError({ statusCode: 400, statusMessage: 'PostgreSQL host is required' })
  if (isRefusedDbHost(host)) throw createError({ statusCode: 400, statusMessage: PRIVATE_DB_HOST_MESSAGE })
  if (!database) throw createError({ statusCode: 400, statusMessage: 'PostgreSQL database is required' })
  if (!sql) throw createError({ statusCode: 400, statusMessage: 'A SQL query is required' })
  if (!isReadOnlyPgSql(sql)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Only read-only queries are allowed (SELECT, WITH, SHOW, TABLE, VALUES, EXPLAIN)'
    })
  }

  let port: number
  try {
    port = parsePgPort(body?.port)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const maxRows = Math.min(Math.max(Math.floor(body?.limit ?? PG_MAX_ROWS) || PG_MAX_ROWS, 1), PG_MAX_ROWS)

  const client = new Client({
    host,
    port,
    database,
    user,
    password,
    ssl: pgSslConfig(body?.sslmode),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: STATEMENT_TIMEOUT_MS,
    application_name: 'nexow',
    // The session defaults to read-only transactions — the database rejects any
    // write that slips past isReadOnlySql (belt-and-suspenders with the guard above).
    options: '-c default_transaction_read_only=on'
  })

  try {
    await client.connect()
    // isReadOnlySql guarantees a single statement, so `query` returns one result
    // (defensively take the last if a driver ever hands back an array).
    const result = await client.query(sql)
    return mapPgResult(Array.isArray(result) ? result[result.length - 1] : result, maxRows)
  } catch (err) {
    const { statusCode, statusMessage } = pgError(err)
    throw createError({ statusCode, statusMessage })
  } finally {
    await client.end().catch(() => {})
  }
})
