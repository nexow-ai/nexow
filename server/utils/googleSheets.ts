// Server-only Google Sheets helpers: the spreadsheet-id parser, the A1 range
// builder, the values → {columns, rows} normalizer, the tab-metadata mapper and
// the error mapper. Kept out of app/ (browser) code so the SERVICE-ACCOUNT
// PRIVATE KEY handling stays server-side only. The network lives in the route;
// everything here is pure and unit-tested.
//
// NO SDK. googleapis is far too heavy for the Cloudflare Workers bundle, and the
// Sheets API v4 is a plain REST surface once you hold a credential. Two are
// accepted, because the two real user situations are genuinely different:
//
//   * SERVICE ACCOUNT (the full path) — the user pastes the JSON key file and
//     shares the spreadsheet with the key's `client_email`. Reaches PRIVATE
//     sheets, and the token is minted server-side from the PEM key (which a
//     browser cannot and must not do). Same machinery as BigQuery, see
//     server/utils/googleAuth.ts.
//   * API KEY (the two-minute path) — a plain Google API key reads any
//     spreadsheet shared as "anyone with the link can view", and nothing else.
//
// The route picks the path by SHAPE (a key file is JSON, an API key is not), so
// the connect form has one credential box instead of a mode the user can get
// wrong. See looksLikeServiceAccountJson in googleAuth.ts.
//
// READ-ONLY BY SCOPE. The service-account JWT requests only
// https://www.googleapis.com/auth/spreadsheets.readonly, so the token Google
// returns is INCAPABLE of writing a cell no matter what reaches the API — that
// scope is the real read-only boundary, exactly as bigquery.readonly is for
// BigQuery. The API-key path is read-only by construction (Google rejects writes
// authenticated by an API key).

/** The one scope the proxy ever requests. Never widen it: it is what makes a
 *  stolen or misused token unable to modify the user's spreadsheets. */
export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly'

/** Sheets API v4 base. */
export const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'

/** Hard ceiling on rows returned to a widget, regardless of the requested limit.
 *  A range can address millions of cells; the bridge copies the result through
 *  postMessage into the sandbox, so the cap is a real memory boundary, not a
 *  style choice. */
export const SHEETS_MAX_ROWS = 20_000

// ---------------------------------------------------------------------------
// Spreadsheet addressing.
// ---------------------------------------------------------------------------

/** Extract the spreadsheet id from either a raw id or any Google Sheets URL
 *  (`https://docs.google.com/spreadsheets/d/<ID>/edit#gid=0`). Users copy the URL
 *  far more often than the id, and a URL pasted into an id field otherwise fails
 *  as a flat 404 with nothing to act on. */
export function parseSpreadsheetId(input: string): string {
  const raw = (input || '').trim()
  if (!raw) {
    throw new Error('A spreadsheet is required — pass its id or its https://docs.google.com/spreadsheets/d/… URL')
  }
  const fromUrl = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)
  const id = fromUrl?.[1] ?? raw
  if (!/^[a-zA-Z0-9-_]+$/.test(id)) {
    throw new Error(`"${raw}" is not a spreadsheet id or URL — copy the link from the Sheets address bar`)
  }
  return id
}

/** Quote a sheet (tab) title for A1 notation. Titles may contain spaces, `!` and
 *  quotes; A1 wraps them in single quotes with `''` as the escape. */
export function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`
}

/**
 * Build the A1 range the values endpoint reads.
 *
 * Three inputs, in the order a caller normally has them:
 *   * `range` already qualified (`Sheet1!A1:D50`) — used verbatim.
 *   * `sheet` + an unqualified `range` (`A1:D50`) — joined, title quoted.
 *   * `sheet` alone — the whole tab.
 * Returns null when neither is given: the caller then resolves the FIRST tab from
 * the spreadsheet's metadata, so `ctx.data.sheet({ spreadsheet })` works with no
 * knowledge of the file's tab names.
 */
export function buildA1Range(sheet?: string, range?: string): string | null {
  const tab = (sheet || '').trim()
  const a1 = (range || '').trim()
  if (a1) {
    if (a1.includes('!')) return a1
    return tab ? `${quoteSheetTitle(tab)}!${a1}` : a1
  }
  if (tab) return quoteSheetTitle(tab)
  return null
}

// ---------------------------------------------------------------------------
// Value normalization. values.get returns a ragged `values: unknown[][]` —
// trailing empty cells are OMITTED, so row lengths differ — plus nothing at all
// for an empty range. Widgets want a rectangular table keyed by column name.
// ---------------------------------------------------------------------------

/** Spreadsheet column label for a zero-based index: 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
  let n = Math.max(0, Math.floor(index))
  let out = ''
  for (;;) {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
    if (n < 0) return out
  }
}

/** Column names for a table `width` wide, from an optional header row. Blank
 *  header cells fall back to the spreadsheet letter and duplicates get a `_2`,
 *  `_3` suffix — rows are objects keyed by column name, so two identical names
 *  would silently drop a column's data. */
export function buildColumns(headerRow: unknown[] | undefined, width: number): string[] {
  const seen = new Map<string, number>()
  const columns: string[] = []
  for (let i = 0; i < width; i++) {
    const raw = headerRow ? headerRow[i] : undefined
    const base = (raw === null || raw === undefined ? '' : String(raw)).trim() || columnLetter(i)
    const hits = (seen.get(base) ?? 0) + 1
    seen.set(base, hits)
    columns.push(hits === 1 ? base : `${base}_${hits}`)
  }
  return columns
}

/** One normalized cell. Sheets already hands back JSON numbers/booleans under
 *  UNFORMATTED_VALUE; an empty cell (`''` or an omitted trailing cell) becomes
 *  null so a widget can chart/aggregate without filtering empty strings. */
function normalizeCell(v: unknown): unknown {
  if (v === undefined || v === null) return null
  if (typeof v === 'string') return v === '' ? null : v
  return v
}

/** The normalized table shape returned to the browser adapter (mirrors the
 *  app-side `SheetTable` without importing across the app/server boundary). */
export interface SheetTableResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

/**
 * Map a ragged `values` matrix into `{ columns, rows, rowCount }`.
 *
 * `header` (default true) treats the first row as column names; pass false for a
 * range with no header, where columns become the spreadsheet letters A, B, C…
 * The table's width is the WIDEST row, not the header's — a header shorter than
 * the data would otherwise truncate real columns.
 */
export function mapSheetValues(
  values: unknown[][] | null | undefined,
  opts: { header?: boolean; limit?: number } = {}
): SheetTableResult {
  const matrix = Array.isArray(values) ? values.filter((r) => Array.isArray(r)) : []
  const width = matrix.reduce((max, row) => Math.max(max, row.length), 0)
  if (!width) return { columns: [], rows: [], rowCount: 0 }

  const useHeader = opts.header !== false
  const headerRow = useHeader ? matrix[0] : undefined
  const body = useHeader ? matrix.slice(1) : matrix
  const columns = buildColumns(headerRow, width)

  const max = Math.min(
    Math.max(Math.floor(opts.limit ?? SHEETS_MAX_ROWS) || SHEETS_MAX_ROWS, 1),
    SHEETS_MAX_ROWS
  )
  const capped = body.length > max ? body.slice(0, max) : body
  const rows = capped.map((row) => {
    const out: Record<string, unknown> = {}
    for (let i = 0; i < columns.length; i++) out[columns[i]!] = normalizeCell(row[i])
    return out
  })
  return { columns, rows, rowCount: rows.length }
}

// ---------------------------------------------------------------------------
// Spreadsheet metadata (the tab list).
// ---------------------------------------------------------------------------

/** Raw `sheets[].properties` subset the tab mapper reads. */
export interface RawSheetProperties {
  sheetId?: number
  title?: string
  index?: number
  sheetType?: string
  hidden?: boolean
  gridProperties?: { rowCount?: number; columnCount?: number }
}

export interface SheetTabResult {
  title: string
  sheetId: number
  index: number
  rowCount?: number
  columnCount?: number
  hidden?: boolean
}

/** Map `spreadsheets.get` metadata to the normalized tab list. Non-grid tabs
 *  (charts, objects) are dropped: they hold no cells to read. */
export function mapSheetTabs(
  raw: { sheets?: { properties?: RawSheetProperties }[] } | null | undefined
): SheetTabResult[] {
  const sheets = Array.isArray(raw?.sheets) ? raw!.sheets! : []
  const tabs: SheetTabResult[] = []
  for (const s of sheets) {
    const p = s?.properties
    if (!p || typeof p.title !== 'string') continue
    if (p.sheetType && p.sheetType !== 'GRID') continue
    const tab: SheetTabResult = {
      title: p.title,
      sheetId: typeof p.sheetId === 'number' ? p.sheetId : 0,
      index: typeof p.index === 'number' ? p.index : tabs.length
    }
    if (typeof p.gridProperties?.rowCount === 'number') tab.rowCount = p.gridProperties.rowCount
    if (typeof p.gridProperties?.columnCount === 'number') tab.columnCount = p.gridProperties.columnCount
    if (p.hidden) tab.hidden = true
    tabs.push(tab)
  }
  return tabs.sort((a, b) => a.index - b.index)
}

/** The first readable tab — what a request that names no sheet/range reads. */
export function firstVisibleTab(tabs: SheetTabResult[]): SheetTabResult | null {
  return tabs.find((t) => !t.hidden) ?? tabs[0] ?? null
}

// ---------------------------------------------------------------------------
// Error mapping. Three upstream JSON shapes: the OAuth token endpoint's
// {error, error_description} (a bad or revoked key), the Sheets API's
// {error:{code,message,status}}, and plain transport failures.
// ---------------------------------------------------------------------------

/** Map a Google failure to `{ statusCode, statusMessage }`. `mode` shapes the
 *  403/404 guidance, because the fix genuinely differs: a service account needs
 *  the sheet SHARED with its email, an API key needs the sheet public. */
export function googleSheetsError(
  err: unknown,
  mode: 'service_account' | 'api_key' = 'service_account'
): { statusCode: number; statusMessage: string } {
  const e = err as { statusCode?: number; status?: number; data?: unknown; message?: string }
  const statusCode = e?.statusCode || e?.status || 502
  const data = e?.data as
    | { error?: string | { code?: number; message?: string }; error_description?: string }
    | undefined

  // OAuth token endpoint shape: {"error":"invalid_grant","error_description":…}.
  if (typeof data?.error === 'string') {
    const detail = data.error_description ? ` — ${data.error_description}` : ''
    return {
      statusCode: 400,
      statusMessage: `Google rejected the service-account key (${data.error}${detail}). Check the pasted JSON key and that the account still exists.`
    }
  }

  const apiError = typeof data?.error === 'object' && data.error !== null ? data.error : undefined
  const upstream = apiError?.message || e?.message || 'Google Sheets request failed'
  const message = upstream.toString().split('\n')[0]!.slice(0, 300)
  const code = apiError?.code || statusCode

  if (code === 401) {
    return {
      statusCode: 400,
      statusMessage:
        mode === 'api_key'
          ? 'Google rejected the API key — check it is valid and that the Google Sheets API is enabled for its project'
          : 'Google rejected the service-account credentials — check the pasted JSON key file'
    }
  }
  if (code === 403) {
    return {
      statusCode: 400,
      statusMessage:
        mode === 'api_key'
          ? `Google refused the read (${message}). An API key only reads spreadsheets shared as "anyone with the link can view" — share the file, or connect with a service-account key instead.`
          : `Google refused the read (${message}). Share the spreadsheet with the service account's client_email (Viewer is enough), and enable the Google Sheets API for its project.`
    }
  }
  if (code === 404) {
    return {
      statusCode: 400,
      statusMessage:
        mode === 'api_key'
          ? 'Google Sheets returned 404 — check the spreadsheet id, and that the file is shared as "anyone with the link can view"'
          : "Google Sheets returned 404 — check the spreadsheet id, and that the file is shared with the service account's client_email"
    }
  }
  if (code === 400 && /Unable to parse range/i.test(message)) {
    return {
      statusCode: 400,
      statusMessage: `${message}. Use A1 notation (e.g. 'Sheet1!A1:D100'), and pass the tab name exactly as it appears in the spreadsheet.`
    }
  }
  if (code >= 400 && code < 500) return { statusCode: 400, statusMessage: message }
  return { statusCode: 502, statusMessage: message }
}
