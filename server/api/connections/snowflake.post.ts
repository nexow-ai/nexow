// Snowflake SQL REST API v2 proxy. NO DRIVER: Snowflake's official Node driver
// cannot ride the Cloudflare Workers bundle, but the warehouse also speaks plain
// HTTPS — POST https://<account>.snowflakecomputing.com/api/v2/statements with a
// JSON {statement, timeout, warehouse?, database?} body — so this route is pure
// fetch. Auth is a PROGRAMMATIC ACCESS TOKEN (Bearer + the
// X-Snowflake-Authorization-Token-Type: PROGRAMMATIC_ACCESS_TOKEN header);
// classic passwords do NOT work on the REST API, and the error mapper says so on
// a 401. Credentials transit this route but are never persisted or logged.
//
// SAFETY: this is the authoritative read-only boundary. The SQL originates in
// untrusted (AI-generated) widget code, so anything that isn't a single read-only
// statement (isReadOnlySnowflakeSql) is rejected before any network, and the
// result is row-capped in the mapper. A server-side statement timeout bounds
// runaway queries; if Snowflake answers 202 (statement still executing) the route
// polls the statementHandle a bounded number of times before giving up.
//
// The SQL guard, host builder, result mapper and error mapper live in
// server/utils/snowflake.ts (pure + unit-tested).

import {
  SNOWFLAKE_MAX_ROWS,
  isReadOnlySnowflakeSql,
  mapSnowflakeResult,
  snowflakeError,
  snowflakeHost,
  type SnowflakeRowType
} from '../../utils/snowflake'

interface SnowflakeProxyBody {
  /** Account identifier, e.g. 'myorg-myaccount'. */
  account?: string
  /** Login name — informational; the PAT itself identifies the user. */
  user?: string
  /** Programmatic access token (PAT). */
  token?: string
  warehouse?: string
  database?: string
  sql?: string
  /** Row cap; clamped to SNOWFLAKE_MAX_ROWS. */
  limit?: number
}

/** What the statements endpoint returns once a statement has completed. */
interface SnowflakeStatementResponse {
  resultSetMetaData?: { rowType?: SnowflakeRowType[] }
  data?: (string | null)[][]
  statementHandle?: string
  message?: string
}

/** Ask Snowflake to run the statement synchronously for up to this long before
 *  falling back to async (202 + polling). */
const STATEMENT_TIMEOUT_S = 30
/** Bounded polling of an async (202) statement: ~20s on top of the sync window. */
const POLL_DELAY_MS = 1_000
const POLL_MAX = 20

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export default defineEventHandler(async (event) => {
  const body = await readBody<SnowflakeProxyBody>(event)
  const sql = (body?.sql ?? '').trim()
  const token = (body?.token ?? '').trim()
  const warehouse = (body?.warehouse ?? '').trim()
  const database = (body?.database ?? '').trim()

  if (!token) throw createError({ statusCode: 400, statusMessage: 'Snowflake programmatic access token (PAT) is required' })
  if (!sql) throw createError({ statusCode: 400, statusMessage: 'A SQL query is required' })
  if (!isReadOnlySnowflakeSql(sql)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Only read-only queries are allowed (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN)'
    })
  }

  let host: string
  try {
    host = snowflakeHost(body?.account)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const maxRows = Math.min(Math.max(Math.floor(body?.limit ?? SNOWFLAKE_MAX_ROWS) || SNOWFLAKE_MAX_ROWS, 1), SNOWFLAKE_MAX_ROWS)

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'X-Snowflake-Authorization-Token-Type': 'PROGRAMMATIC_ACCESS_TOKEN',
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }

  try {
    let res = (await $fetch<unknown>(`https://${host}/api/v2/statements`, {
      method: 'POST',
      headers,
      body: {
        statement: sql,
        timeout: STATEMENT_TIMEOUT_S,
        ...(warehouse ? { warehouse } : {}),
        ...(database ? { database } : {})
      }
    })) as SnowflakeStatementResponse

    // A 202 body has a statementHandle but no result set yet: the statement is
    // still executing. Poll the handle (GET returns 202+status until complete,
    // then 200 + the result) a bounded number of times.
    let polls = 0
    while (!res?.resultSetMetaData && res?.statementHandle && polls < POLL_MAX) {
      polls += 1
      await sleep(POLL_DELAY_MS)
      res = (await $fetch<unknown>(`https://${host}/api/v2/statements/${encodeURIComponent(res.statementHandle)}`, {
        headers
      })) as SnowflakeStatementResponse
    }
    if (!res?.resultSetMetaData) {
      throw createError({
        statusCode: 504,
        statusMessage: 'Snowflake statement is still running — narrow the query or add a LIMIT and try again'
      })
    }

    return mapSnowflakeResult(res.resultSetMetaData.rowType, res.data, maxRows)
  } catch (err) {
    // Re-throw our own createError (the 504 above) untouched.
    if ((err as { statusCode?: number; statusMessage?: string })?.statusMessage?.includes('still running')) throw err
    const { statusCode, statusMessage } = snowflakeError(err)
    throw createError({ statusCode, statusMessage })
  }
})
