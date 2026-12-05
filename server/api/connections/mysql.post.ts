// MySQL wire-protocol proxy. Like Postgres (and unlike the HTTP-interface
// databases such as ClickHouse), MySQL speaks a binary protocol over a raw TCP
// socket — unreachable from a browser — so this route uses the `mysql2/promise`
// driver to connect on the client's behalf. Cloudflare Workers supports mysql2
// with the `nodejs_compat` flag (it is on Workers' recommended-driver list); the
// driver is imported lazily inside the handler so the Workers bundle only pays
// for it when a MySQL connection is actually used. Credentials transit this route
// but are never persisted or logged server-side.
//
// SAFETY: this is the authoritative read-only boundary. The SQL originates in
// untrusted (AI-generated) widget code, so we (1) reject anything that isn't a
// single read-only statement (isReadOnlyMysqlSql), (2) run
// `SET SESSION TRANSACTION READ ONLY` before the user SQL — with autocommit every
// statement is its own implicit transaction, so MySQL itself rejects any write
// that slips past the lexical guard — and (3) leave the driver's
// `multipleStatements` off so a stacked-statement rider is a hard error. A query
// timeout and a row cap bound runaway queries. The SQL guard, port/ssl mappers and
// result normalizer live in server/utils/mysql.ts (pure + unit-tested).

import {
  MYSQL_MAX_ROWS,
  isReadOnlyMysqlSql,
  mapMysqlResult,
  mysqlError,
  mysqlSslConfig,
  parseMysqlPort,
  type MysqlFieldLike
} from '../../utils/mysql'
import { isRefusedDbHost, PRIVATE_DB_HOST_MESSAGE } from '../../utils/net/privateHost'

interface MysqlProxyBody {
  host?: string
  port?: string | number
  database?: string
  user?: string
  password?: string
  /** 'disable' (default) | 'require' | 'verify-full'. */
  ssl?: string
  sql?: string
  /** Row cap; clamped to MYSQL_MAX_ROWS. */
  limit?: number
}

/** Bound a runaway query and the initial TCP connect. mysql2 has no reliable
 *  per-query timeout option, so the route races the query against a timer and
 *  destroys the socket on expiry (see below). */
const STATEMENT_TIMEOUT_MS = 15_000
const CONNECT_TIMEOUT_MS = 10_000

export default defineEventHandler(async (event) => {
  const body = await readBody<MysqlProxyBody>(event)
  const sql = (body?.sql ?? '').trim()
  const host = (body?.host ?? '').trim()
  const database = (body?.database ?? '').trim()
  const user = (body?.user ?? '').trim() || 'root'
  const password = body?.password ?? ''

  if (!host) throw createError({ statusCode: 400, statusMessage: 'MySQL host is required' })
  if (isRefusedDbHost(host)) throw createError({ statusCode: 400, statusMessage: PRIVATE_DB_HOST_MESSAGE })
  if (!database) throw createError({ statusCode: 400, statusMessage: 'MySQL database is required' })
  if (!sql) throw createError({ statusCode: 400, statusMessage: 'A SQL query is required' })
  if (!isReadOnlyMysqlSql(sql)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Only read-only queries are allowed (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN)'
    })
  }

  let port: number
  try {
    port = parseMysqlPort(body?.port)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const maxRows = Math.min(Math.max(Math.floor(body?.limit ?? MYSQL_MAX_ROWS) || MYSQL_MAX_ROWS, 1), MYSQL_MAX_ROWS)

  // Lazy driver import: every other request to this Worker never loads mysql2.
  // (CJS interop: the callable surface rides `default` under dynamic import.)
  const mod = await import('mysql2/promise')
  const driver = mod.default ?? mod

  let conn: Awaited<ReturnType<typeof driver.createConnection>> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    conn = await driver.createConnection({
      host,
      port,
      database,
      user,
      password,
      ssl: mysqlSslConfig(body?.ssl),
      connectTimeout: CONNECT_TIMEOUT_MS,
      multipleStatements: false
    })
    // The session defaults to read-only transactions — with autocommit each
    // statement is its own transaction, so the database rejects any write that
    // slips past isReadOnlyMysqlSql (belt-and-suspenders with the guard above).
    await conn.query('SET SESSION TRANSACTION READ ONLY')
    const opened = conn
    const [rawRows, fields] = (await Promise.race([
      opened.query(sql),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Destroying the socket aborts the server-side wait; the race rejects
          // with a mapped ETIMEDOUT so the widget sees a clear message.
          opened.destroy()
          reject(Object.assign(new Error('MySQL query timed out'), { code: 'ETIMEDOUT' }))
        }, STATEMENT_TIMEOUT_MS)
      })
    ])) as [unknown, MysqlFieldLike[] | undefined]
    return mapMysqlResult(rawRows, fields, maxRows)
  } catch (err) {
    const { statusCode, statusMessage } = mysqlError(err)
    throw createError({ statusCode, statusMessage })
  } finally {
    if (timer) clearTimeout(timer)
    if (conn) {
      const opened = conn
      await opened.end().catch(() => {
        try {
          opened.destroy()
        } catch {
          /* already gone */
        }
      })
    }
  }
})
