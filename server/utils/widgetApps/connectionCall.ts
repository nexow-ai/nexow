// `ctx.connections.*` for a widget backend: open one of the DEPLOYER's stored
// connections and run one read-only method on it, server-side.
//
// Two stores hold a deployer's credentials and a backend may name either kind by
// id. `bot_connections` (the cloud connections bots and agents made, sealed with
// the server key) is tried first because it also knows the venue and the
// sub-account; the vault (`user_secrets` `connection:<id>`, the connections the
// Connections panel syncs) is the fallback, and knows only the credential map — so
// a vault-backed call must say which venue it is for (`params.venue`). Neither
// plaintext outlives the call.
//
// Dispatch reuses the three existing server executors rather than growing a
// fourth: the publishable read methods go through venueRead (the whitelist that
// keeps every money-moving and destructive method unreachable by name), `account`
// through venueAccount, `wallet` through the keyless snapshot fetchers, and
// `sinkInsert` through connectionSink (the one WRITE, to the deployer's own
// database, with a fixed column list). Anything not on those lists is refused
// by name here.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import type { Database } from '~/types/database.types'
import type { ProviderConnection } from '~/connections/providers/lib/types'
import { isPublishableDataMethod } from '~/widgets/dataSignature'
import { OwnerConnectionError, decryptOwnerConnection } from '../ownerConnection'
import { VenueReadError, callVenueRead } from '../venueRead'
import { fetchOpenTrades } from '../venueAccount'
import { fetchKeylessWallet } from '../botRuntime'
import { withDeadline } from '../withDeadline'
import { openCloudConnection, type OpenedConnection } from './ownerConnections'
import { isKeylessProvider } from '~/connections/keylessProviders'
import { isWalletBotProvider } from '~/widgets/apps/processors'
import type { SinkRow } from '~/bots/contract'
import { MAX_SINK_ROWS, writeSinkRows } from './connectionSink'

/** Wall clock for one venue call. The widget-API step budget, so a stalled venue
 *  costs the backend one error rather than its whole invocation. */
export const CONNECTION_CALL_TIMEOUT_MS = 15_000

/** The extra methods beyond venueRead's publishable list. */
const EXTRA_METHODS = new Set(['account', 'wallet', 'sinkInsert'])

export function isConnectionMethod(method: string): boolean {
  return isPublishableDataMethod(method) || EXTRA_METHODS.has(method)
}

export interface DeployerConnection extends OpenedConnection {
  /** Where the credential came from; the vault kind needs `params.venue`. `keyless`
   *  is a public venue (or a watch-only wallet chain) addressed by its provider id —
   *  no credential exists and none is looked up. */
  source: 'cloud' | 'vault' | 'keyless'
}

/** A "connection id" that is really a public venue or wallet provider: the converted
 *  bots declare `binance` / `metamask` in permissions.connections and call it like a
 *  connection, exactly as the bot runner read keyless sources. */
export function isKeylessConnectionId(id: string): boolean {
  return isKeylessProvider(id) || isWalletBotProvider(id)
}

/**
 * Open the deployer's connection by id: cloud store first, vault second. A
 * connection missing from both is one message — the backend author owns both
 * stores, so naming which one was searched tells them nothing they cannot see.
 */
export async function openDeployerConnection(
  supabase: SupabaseClient<Database>,
  deployerId: string,
  connectionId: string,
  event: H3Event
): Promise<DeployerConnection> {
  if (isKeylessConnectionId(connectionId)) {
    return { source: 'keyless', providerId: connectionId, environment: null, accountId: null, credentials: {} }
  }
  try {
    const cloud = await openCloudConnection(supabase, deployerId, connectionId)
    return { ...cloud, source: 'cloud' }
  } catch (err) {
    // A decrypt failure names a misconfigured key and must surface; only "no such
    // row" falls through to the vault.
    if (err instanceof Error && !/not found/i.test(err.message)) throw err
  }
  try {
    const vault = await decryptOwnerConnection(supabase, deployerId, connectionId, event)
    return {
      source: 'vault',
      providerId: '',
      environment: null,
      accountId: null,
      credentials: { apiKey: vault.apiKey, ...vault.meta }
    }
  } catch (err) {
    if (err instanceof OwnerConnectionError) {
      throw new Error(`connection "${connectionId}" is not available — reconnect it in Connections or the Bots panel`)
    }
    throw err
  }
}

/** The adapter-facing view (toRuntimeConn's shape, built from the stored row). */
export function toProviderConnection(conn: DeployerConnection, venueId: string): ProviderConnection {
  const { apiKey, ...extra } = conn.credentials
  const meta: Record<string, string> = { ...extra }
  if (conn.environment) meta.environment = conn.environment === 'demo' ? 'practice' : conn.environment
  if (conn.accountId) meta.accountId = conn.accountId
  return { providerId: venueId, apiKey: apiKey ?? '', meta }
}

function requireVenue(conn: DeployerConnection, params: Record<string, unknown>): string {
  const fromParams = typeof params.venue === 'string' && params.venue ? params.venue : (typeof params.provider === 'string' ? params.provider : '')
  const venue = conn.providerId || fromParams
  if (!venue) throw new Error('this connection does not record its venue — pass params.venue (the provider id)')
  return venue
}

/**
 * Run one method. Throws with a message the run log can carry; the venue's own
 * failure text is passed through because the reader is the credential's owner.
 */
export async function callDeployerConnection(i: {
  conn: DeployerConnection
  method: string
  params: Record<string, unknown>
  deploymentId: string
  now?: number
}): Promise<unknown> {
  const { conn, method, params } = i
  if (!isConnectionMethod(method)) throw new Error(`'${method}' is not a method a backend may call on a connection`)

  const work = (async (): Promise<unknown> => {
    switch (method) {
      case 'account': {
        if (!conn.providerId) throw new Error('account reads need a cloud connection (Bots panel) that records its venue')
        return fetchOpenTrades(conn)
      }
      case 'wallet': {
        const provider = requireVenue(conn, params)
        const address = typeof params.address === 'string' && params.address ? params.address : (conn.credentials.address ?? '')
        if (!address) throw new Error('wallet reads need params.address (the public address to watch)')
        return fetchKeylessWallet({
          provider,
          chain: typeof params.chain === 'string' ? params.chain : undefined,
          address
        } as Parameters<typeof fetchKeylessWallet>[0])
      }
      case 'sinkInsert': {
        const table = typeof params.table === 'string' ? params.table : ''
        if (!table) throw new Error('sinkInsert needs params.table')
        const rowsIn = Array.isArray(params.rows) ? params.rows : []
        if (rowsIn.length > MAX_SINK_ROWS) throw new Error(`sinkInsert writes at most ${MAX_SINK_ROWS} rows per call`)
        // Rows arrive either as emitted signals ({ topic, payload }) or as the fixed
        // sink shape a converted bot already builds ({ bot_id, topic, fired_at,
        // payload: JSON string }). Accept both: the external table has readers outside
        // Nexow, so a converted bot must keep writing the SAME bot_id and the same
        // payload text it always did, not the deployment id.
        const firedAt = new Date(i.now ?? Date.now()).toISOString()
        const rows: SinkRow[] = rowsIn.map((r) => {
          const row = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
          const payload = typeof row.payload === 'string'
            ? row.payload
            : JSON.stringify(row.payload && typeof row.payload === 'object' ? row.payload : {})
          return {
            bot_id: typeof row.bot_id === 'string' && row.bot_id ? row.bot_id : i.deploymentId,
            topic: typeof row.topic === 'string' && row.topic ? row.topic : 'row',
            fired_at: typeof row.fired_at === 'string' && row.fired_at ? row.fired_at : firedAt,
            payload
          }
        })
        const providerId = requireVenue(conn, params)
        const inserted = await writeSinkRows({ providerId, credentials: conn.credentials, table, rows })
        return { inserted }
      }
      default: {
        const venue = requireVenue(conn, params)
        try {
          return await callVenueRead(method, venue, params, toProviderConnection(conn, venue))
        } catch (err) {
          if (err instanceof VenueReadError) throw new Error(err.message)
          throw err
        }
      }
    }
  })()

  return withDeadline(work, CONNECTION_CALL_TIMEOUT_MS, 'the connection did not answer in time')
}
