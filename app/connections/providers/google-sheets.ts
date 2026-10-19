// Google Sheets — the user's own spreadsheets, read through the Sheets API v4.
// Like BigQuery this is a DATABASE connector (kind=db), not a market venue: it
// serves a TABLE, not candles. But a spreadsheet has no query language, so
// instead of `query` it implements the `fetchSheet` capability — addressed by
// file + tab + A1 range — and a widget reads it with
// ctx.data.sheet({ provider: 'google_sheets', spreadsheet, range }). The result
// is the same { columns, rows, rowCount } shape ctx.data.query() returns, so a
// table/chart widget renders either without knowing which it got.
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/google-sheets. Two credentials are accepted and the SHAPE
// picks the path (see server/utils/googleSheets.ts):
//   * a SERVICE-ACCOUNT JSON key → the server mints a short-lived OAuth token
//     from the PEM private key with node:crypto, which a browser cannot (and must
//     not) do, and only ever with the spreadsheets.readonly scope — making the
//     proxy the authoritative read-only boundary. Reaches PRIVATE spreadsheets
//     shared with the key's client_email.
//   * an API KEY → reads spreadsheets shared as "anyone with the link can view".
// Either way there is no browser-direct toggle (see DIRECT_BLOCKED_VENUES); the
// adapter here is a thin, browser-safe forwarder.

import type {
  Candle,
  DataParams,
  SheetParams,
  SheetTab,
  SheetTable,
  SheetTabsParams
} from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the pasted credential as the apiKey and
// an optional default spreadsheet as meta.spreadsheet (see toRuntimeConn).
// validate() runs against the raw {apiKey, meta} the connect form collects, which
// carries the same fields, so both paths funnel through one request builder.
// ---------------------------------------------------------------------------

interface SheetsAuth {
  credential: string
  /** The connection's default spreadsheet, used when a call names none. */
  spreadsheet: string
}

function authFromConn(conn: ProviderConnection | null): SheetsAuth {
  return {
    credential: conn?.apiKey ?? '',
    spreadsheet: conn?.meta?.spreadsheet ?? ''
  }
}

function sheetsCall<T>(auth: SheetsAuth, body: Record<string, unknown>): Promise<T> {
  return $fetch<unknown>('/api/connections/google-sheets', {
    method: 'POST',
    body: { credential: auth.credential, ...body }
  }) as Promise<T>
}

/** The spreadsheet a call targets: the one it names, else the connection's
 *  default. Failing HERE (rather than letting an empty id reach Google and come
 *  back as a 404 about a file that was never named) is the difference between an
 *  actionable message and a puzzle. */
function targetSpreadsheet(auth: SheetsAuth, requested?: string): string {
  const id = (requested ?? '').trim() || auth.spreadsheet
  if (!id) {
    throw new Error(
      'No spreadsheet given — pass { spreadsheet: "<id or URL>" }, or set a default spreadsheet on the Google Sheets connection'
    )
  }
  return id
}

const NOT_A_FEED =
  'Google Sheets is a spreadsheet — read it with ctx.data.sheet({ spreadsheet, range, provider: "google_sheets" }), not history()/subscribe().'

export const googleSheets: MarketProvider = {
  id: 'google_sheets',
  name: 'Google Sheets',
  description:
    'Your own Google spreadsheets, read through the Sheets API v4. A SPREADSHEET connector, not a market feed: read a range with ctx.data.sheet({ spreadsheet, sheet, range, provider: "google_sheets" }) — it returns { columns, rows, rowCount } exactly like a SQL query result (first row = column names unless header:false) — and list a file\'s tabs with ctx.data.sheetTabs({ spreadsheet }). Connect with a service-account JSON key (then share the spreadsheet with its client_email) to read PRIVATE files, or with a plain Google API key to read files shared as "anyone with the link can view". Read-only: the server-minted token carries only the spreadsheets.readonly scope.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const credential = (apiKey ?? '').trim()
    if (!credential) {
      throw new Error('Paste a service-account JSON key file, or a Google API key')
    }
    // Fail fast, client-side, on an unusable service-account paste — the server
    // re-validates, but a paste error should not cost a network round-trip to
    // diagnose. A non-JSON credential is an API key and needs no shape check.
    if (credential.startsWith('{')) {
      let parsed: { client_email?: unknown; private_key?: unknown }
      try {
        parsed = JSON.parse(credential)
      } catch {
        throw new Error('Paste the full service-account JSON key file (IAM → Service accounts → Keys → Add key → JSON)')
      }
      if (typeof parsed?.client_email !== 'string' || typeof parsed?.private_key !== 'string') {
        throw new Error('Service-account JSON must contain "client_email" and "private_key" — paste the whole key file')
      }
    }
    const spreadsheet = (meta.spreadsheet ?? '').trim()
    if (!spreadsheet) {
      // Nothing to prove the credential against yet: a key alone is valid for any
      // file it can reach, and Google has no "whoami" for spreadsheets. Accept it
      // — the first ctx.data.sheet() call reports any real problem, with the
      // sharing guidance the error mapper attaches.
      return { accounts: [] }
    }
    // A default spreadsheet was given: read its tab list, which proves the
    // credential, the sharing, and the id in one cheap call.
    await sheetsCall<{ tabs: SheetTab[] }>({ credential, spreadsheet }, { spreadsheet, op: 'tabs' })
    return { accounts: [] }
  },
  fetchSheet: (params: SheetParams, conn: ProviderConnection | null): Promise<SheetTable> => {
    if (!conn) throw new Error('Connect Google Sheets to read a spreadsheet')
    const auth = authFromConn(conn)
    return sheetsCall<SheetTable>(auth, {
      op: 'values',
      spreadsheet: targetSpreadsheet(auth, params.spreadsheet),
      sheet: params.sheet,
      range: params.range,
      header: params.header,
      limit: params.limit
    })
  },
  listSheetTabs: async (params: SheetTabsParams, conn: ProviderConnection | null): Promise<SheetTab[]> => {
    if (!conn) throw new Error('Connect Google Sheets to list a spreadsheet\'s tabs')
    const auth = authFromConn(conn)
    const res = await sheetsCall<{ tabs?: SheetTab[] }>(auth, {
      op: 'tabs',
      spreadsheet: targetSpreadsheet(auth, params?.spreadsheet)
    })
    return res?.tabs ?? []
  },
  // Google Sheets is not a candle source; the two market methods exist only to
  // satisfy the provider interface and point the caller at ctx.data.sheet instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
