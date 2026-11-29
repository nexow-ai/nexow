// Server-side data capabilities for DEPLOYED agent runs — the delegate executor
// behind makeAgentExecutor when there is no browser. Mirrors the copilot executor's
// result convention ({ content, isError?, meta? }, capped JSON) so the model sees
// the same tool behavior in the Test tab and in a scheduled run.
//
// Scope is deliberately the server-safe subset: keyless market history (the bots
// Tier-1 constraint — only venues whose fetchHistory hits the public API directly
// work inside a scheduled task), and db/account/trading through the user's
// connections (legacy bot_connections, else the account vault — see
// openAccountConnection). Trading runs every venue's own adapter (venueAccount.ts).
// Widget, social and vector tools are browser-only and never appear in a deployed
// run's tool defs.

import { Client } from 'pg'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { ToolExecutor, ToolResult } from '~/copilot/copilotAgentLoop'
import type { AgentDeploySpec } from '~/agents/deployContract'
import { KEYLESS_PROVIDERS } from '~/connections/keylessProviders'
import { openAccountConnection, type OpenedConnection } from './widgetApps/ownerConnections'
import { clickhouseBaseUrl, isReadOnlySql } from './clickhouse'
import { PG_MAX_ROWS, isReadOnlyPgSql, mapPgResult, parsePgPort, pgSslConfig } from './postgres'
import { fetchCloudPositions, fetchOpenTrades, placeCloudOrder, closeCloudPosition, type CloudOrderResult } from './venueAccount'

/** Cap a value's JSON so a big result never blows the token budget (mirrors
 *  copilotTools.capJson). */
function capJson(value: unknown, maxChars = 6000): string {
  let s: string
  try {
    s = JSON.stringify(value)
  } catch {
    s = String(value)
  }
  return s.length > maxChars ? `${s.slice(0, maxChars)}… (truncated)` : s
}

/** Row cap for agent SQL results — far tighter than the widget proxy's 50k: the
 *  result is fed to a language model, not a table component. */
const AGENT_SQL_MAX_ROWS = 500
const STATEMENT_TIMEOUT_MS = 15_000
const CONNECT_TIMEOUT_MS = 10_000

/** market_history over the keyless (Tier-1) venues. */
export async function serverMarketHistory(input: Record<string, unknown>): Promise<ToolResult> {
  const symbol = String(input.symbol ?? '').trim()
  if (!symbol) throw new Error('market_history requires a symbol')
  const venueId = typeof input.venueId === 'string' && input.venueId ? input.venueId : 'binance'
  const provider = KEYLESS_PROVIDERS[venueId]
  if (!provider) {
    throw new Error(`Scheduled runs can read market data from: ${Object.keys(KEYLESS_PROVIDERS).join(', ')} (keyless venues only).`)
  }
  const candles = await provider.fetchHistory(
    {
      symbol,
      interval: typeof input.interval === 'string' ? input.interval : undefined,
      limit: typeof input.limit === 'number' ? input.limit : 200,
      provider: venueId
    },
    null
  )
  const first = candles[0]
  const last = candles[candles.length - 1]
  return {
    content: candles.length
      ? `${candles.length} candles for ${symbol} on ${venueId}. First close ${first?.close}, last close ${last?.close}.\n${capJson(candles.slice(-100))}`
      : `No candles returned for ${symbol} on ${venueId}.`,
    meta: { venueId, symbol, count: candles.length }
  }
}

/** Read-only SQL against the deployment's cloud db connection (postgres/clickhouse). */
export async function serverQueryDatabase(conn: OpenedConnection, input: Record<string, unknown>): Promise<ToolResult> {
  const sql = String(input.sql ?? '').trim()
  if (!sql) throw new Error('query_database requires sql')
  const limit = Math.min(Math.max(Math.floor(Number(input.limit) || AGENT_SQL_MAX_ROWS), 1), AGENT_SQL_MAX_ROWS)

  if (conn.providerId === 'clickhouse') {
    if (!isReadOnlySql(sql)) {
      throw new Error('Only read-only queries are allowed (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN)')
    }
    const origin = clickhouseBaseUrl(conn.credentials.baseUrl)
    const params = new URLSearchParams({
      default_format: 'JSON',
      readonly: '2',
      max_result_rows: String(limit),
      result_overflow_mode: 'break',
      max_execution_time: '30'
    })
    const database = (conn.credentials.database ?? '').trim()
    if (database) params.set('database', database)
    const res = await $fetch<{ meta?: { name: string }[], data?: unknown[], rows?: number }>(`${origin}/?${params.toString()}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-ClickHouse-User': (conn.credentials.username ?? '').trim() || 'default',
        'X-ClickHouse-Key': conn.credentials.apiKey ?? ''
      },
      body: sql
    })
    const columns = (res.meta ?? []).map((m) => m.name)
    const rows = res.data ?? []
    return {
      content: `Returned ${rows.length} row(s). Columns: ${columns.join(', ')}.\n${capJson(rows)}`,
      meta: { columns, rowCount: rows.length }
    }
  }

  if (conn.providerId === 'postgres') {
    if (!isReadOnlyPgSql(sql)) {
      throw new Error('Only read-only queries are allowed (SELECT, WITH, SHOW, TABLE, VALUES, EXPLAIN)')
    }
    const host = (conn.credentials.host ?? '').trim()
    const database = (conn.credentials.database ?? '').trim()
    if (!host || !database) throw new Error('This PostgreSQL connection has no host/database')
    const client = new Client({
      host,
      port: parsePgPort(conn.credentials.port),
      database,
      user: (conn.credentials.user ?? '').trim() || 'postgres',
      password: conn.credentials.apiKey ?? '',
      ssl: pgSslConfig(conn.credentials.sslmode),
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      statement_timeout: STATEMENT_TIMEOUT_MS,
      query_timeout: STATEMENT_TIMEOUT_MS,
      application_name: 'nexow-agent',
      options: '-c default_transaction_read_only=on'
    })
    try {
      await client.connect()
      const result = await client.query(sql)
      const mapped = mapPgResult(Array.isArray(result) ? result[result.length - 1] : result, Math.min(limit, PG_MAX_ROWS))
      return {
        content: `Returned ${mapped.rowCount} row(s). Columns: ${mapped.columns.join(', ')}.\n${capJson(mapped.rows)}`,
        meta: { columns: mapped.columns, rowCount: mapped.rowCount }
      }
    } finally {
      await client.end().catch(() => {})
    }
  }

  throw new Error(`Scheduled runs can query postgres or clickhouse connections, not '${conn.providerId}'`)
}

/** Read-only broker snapshot (open trades / positions) for the deployment's broker connection. */
export async function serverAccountSnapshot(conn: OpenedConnection): Promise<ToolResult> {
  if (conn.providerId !== 'oanda') {
    const positions = await fetchCloudPositions(conn)
    return {
      content: positions.length
        ? `${positions.length} open position(s) on ${conn.providerId}.\n${capJson(positions)}`
        : `No open positions on ${conn.providerId}.`,
      meta: { venueId: conn.providerId, count: positions.length }
    }
  }
  const trades = await fetchOpenTrades(conn)
  const pl = trades.reduce((sum, t) => sum + t.unrealizedPL, 0)
  return {
    content: trades.length
      ? `${trades.length} open trade(s) on ${conn.providerId} (unrealized P/L ${pl.toFixed(2)}).\n${capJson(trades)}`
      : `No open trades on ${conn.providerId}.`,
    meta: { venueId: conn.providerId, count: trades.length }
  }
}

/** One order or close a server run placed — what its caller announces (Notices + push). */
export interface ServerTrade {
  action: 'order' | 'close'
  venue: string
  symbol: string
  side?: string
  units?: number
  result: CloudOrderResult
}

/**
 * Build the deployed-run delegate executor for one run. Trading is re-gated here
 * (never trust the tool defs alone): the snapshot's unattendedTrading flag must be
 * set AND the per-run order counter must be under the cap. `onTrade` hears every
 * order that went out; a failure there never fails the trade, which already happened.
 */
export function makeServerDataExecutor(
  db: SupabaseClient<Database>,
  userId: string,
  spec: AgentDeploySpec,
  opts: { onTrade?: (trade: ServerTrade) => Promise<void> } = {}
): ToolExecutor {
  let ordersPlaced = 0
  const announce = async (trade: ServerTrade) => {
    try {
      await opts.onTrade?.(trade)
    } catch (err) {
      console.warn('[agents] trade announcement failed', err)
    }
  }
  const openById = new Map<string, Promise<OpenedConnection>>()
  const open = (connectionId: string): Promise<OpenedConnection> => {
    let p = openById.get(connectionId)
    if (!p) {
      p = openAccountConnection(db, userId, connectionId)
      openById.set(connectionId, p)
    }
    return p
  }

  return async function executeTool(name, input): Promise<ToolResult> {
    try {
      switch (name) {
        case 'market_history':
          return await serverMarketHistory(input)

        case 'query_database': {
          if (!spec.tools.grants.db || !spec.tools.dbConnectionId) {
            return { content: 'No cloud database connection is set for this agent.', isError: true }
          }
          return await serverQueryDatabase(await open(spec.tools.dbConnectionId), input)
        }

        case 'account_snapshot': {
          if (!spec.tools.grants.account || !spec.tools.brokerConnectionId) {
            return { content: 'No cloud broker connection is set for this agent.', isError: true }
          }
          return await serverAccountSnapshot(await open(spec.tools.brokerConnectionId))
        }

        case 'place_order': {
          if (!spec.tools.grants.trading || spec.tools.unattendedTrading !== true || !spec.tools.brokerConnectionId) {
            return { content: 'Unattended trading is not enabled for this agent.', isError: true }
          }
          if (ordersPlaced >= spec.tools.maxOrdersPerRun) {
            return { content: `Order limit reached — this agent may place at most ${spec.tools.maxOrdersPerRun} order(s) per run.`, isError: true }
          }
          const symbol = String(input.symbol ?? '').trim()
          const magnitude = Math.abs(Number(input.units ?? 0))
          if (!symbol || !magnitude) return { content: 'place_order requires symbol and units.', isError: true }
          if (input.type === 'limit') {
            return { content: 'Scheduled runs place market orders only — nobody watches a resting limit order.', isError: true }
          }
          ordersPlaced++
          const units = input.side === 'sell' ? -magnitude : magnitude
          const conn = await open(spec.tools.brokerConnectionId)
          const result = await placeCloudOrder(conn, { symbol, units })
          await announce({ action: 'order', venue: conn.providerId, symbol: result.instrument || symbol, side: units < 0 ? 'sell' : 'buy', units: magnitude, result })
          return {
            content: `Order ${result.status}: ${result.units} ${result.instrument}${result.price != null ? ` @ ${result.price}` : ''}${result.reason ? ` (${result.reason})` : ''}.`,
            meta: { result }
          }
        }

        case 'close_position': {
          if (!spec.tools.grants.trading || spec.tools.unattendedTrading !== true || !spec.tools.brokerConnectionId) {
            return { content: 'Unattended trading is not enabled for this agent.', isError: true }
          }
          if (ordersPlaced >= spec.tools.maxOrdersPerRun) {
            return { content: `Order limit reached — this agent may place at most ${spec.tools.maxOrdersPerRun} order(s) per run.`, isError: true }
          }
          const symbol = String(input.symbol ?? '').trim()
          if (!symbol) return { content: 'close_position requires a symbol.', isError: true }
          ordersPlaced++
          const side = input.side === 'long' || input.side === 'short' ? input.side : undefined
          const conn = await open(spec.tools.brokerConnectionId)
          const result = await closeCloudPosition(conn, { symbol, side })
          await announce({ action: 'close', venue: conn.providerId, symbol: result.instrument || symbol, ...(side ? { side } : {}), result })
          return {
            content: `Close ${result.status}: ${result.units} ${result.instrument}${result.reason ? ` (${result.reason})` : ''}.`,
            meta: { result }
          }
        }

        default:
          return { content: `The "${name}" tool is not available in scheduled runs.`, isError: true }
      }
    } catch (e) {
      return { content: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }
}
