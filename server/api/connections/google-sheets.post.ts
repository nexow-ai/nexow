// Google Sheets REST proxy. NO SDK: googleapis is far too heavy for the
// Cloudflare Workers bundle, and Sheets v4 is a plain REST surface once a
// credential is in hand. Two are accepted, picked by SHAPE so the connect form
// needs no mode selector (see server/utils/googleSheets.ts for the full
// rationale):
//
//   * a pasted SERVICE-ACCOUNT JSON key → the route mints the access token itself
//     (RS256-signed JWT via node:crypto, exchanged at oauth2.googleapis.com,
//     cached ~50min per key+scope). Reaches PRIVATE spreadsheets that were shared
//     with the key's client_email. The key transits this route but is never
//     persisted or logged server-side.
//   * a plain API KEY → sent as `?key=`, which Google honours only for
//     spreadsheets shared as "anyone with the link can view".
//
// SAFETY: read-only twice over. The minted token carries ONLY the
// spreadsheets.readonly scope, so Google itself refuses any write no matter what
// arrives here; and the route only ever calls the two READ endpoints
// (spreadsheets.get for tab metadata, values.get for a range). The row cap is
// applied after parsing, and a limit with no explicit range is pushed down into
// the A1 range so a 500k-row sheet is never downloaded to be thrown away.

import { GOOGLE_TOKEN_URL, looksLikeServiceAccountJson, parseServiceAccount, getCachedGoogleToken, setCachedGoogleToken, signServiceAccountJwt, type ServiceAccount } from '../../utils/googleAuth'
import {
  SHEETS_API_BASE,
  SHEETS_MAX_ROWS,
  SHEETS_SCOPE,
  buildA1Range,
  firstVisibleTab,
  googleSheetsError,
  mapSheetTabs,
  mapSheetValues,
  parseSpreadsheetId,
  quoteSheetTitle,
  type SheetTabResult
} from '../../utils/googleSheets'

interface SheetsProxyBody {
  /** The stored credential: a service-account JSON key file, or an API key. */
  credential?: string
  /** Spreadsheet id or any Sheets URL. */
  spreadsheet?: string
  /** Tab name; omit (with `range`) to read the first tab. */
  sheet?: string
  /** A1 range, qualified (`Sheet1!A1:D`) or not (`A1:D`). */
  range?: string
  /** false = no header row; columns become the spreadsheet letters. */
  header?: boolean
  /** Row cap, clamped to SHEETS_MAX_ROWS. */
  limit?: number
  /** 'values' (default) reads a range; 'tabs' lists the spreadsheet's tabs. */
  op?: 'values' | 'tabs'
}

/** Metadata fields the tab list needs — asking for the whole document would pull
 *  every cell of every sheet back with it. */
const META_FIELDS = 'properties.title,sheets.properties'

/** Mint (or reuse) a readonly-scoped access token for this service account. */
async function accessToken(sa: ServiceAccount): Promise<string> {
  const cached = getCachedGoogleToken(sa.client_email, SHEETS_SCOPE)
  if (cached) return cached
  const res = (await $fetch<unknown>(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signServiceAccountJwt(sa, SHEETS_SCOPE)
    }).toString()
  })) as { access_token?: string }
  if (!res?.access_token) throw createError({ statusCode: 502, statusMessage: 'Google returned no access token' })
  setCachedGoogleToken(sa.client_email, SHEETS_SCOPE, res.access_token)
  return res.access_token
}

export default defineEventHandler(async (event) => {
  const body = await readBody<SheetsProxyBody>(event)
  const credential = (body?.credential ?? '').trim()
  const op = body?.op === 'tabs' ? 'tabs' : 'values'

  if (!credential) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Connect Google Sheets with a service-account JSON key or an API key'
    })
  }

  let spreadsheetId: string
  try {
    spreadsheetId = parseSpreadsheetId(body?.spreadsheet ?? '')
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  // The credential's SHAPE picks the auth path; the mode is then carried into the
  // error mapper, because a 403 means different things (share the file with the
  // service account vs make the file link-viewable) and a generic message would
  // send the user to the wrong fix.
  const mode: 'service_account' | 'api_key' = looksLikeServiceAccountJson(credential) ? 'service_account' : 'api_key'
  let sa: ServiceAccount | null = null
  if (mode === 'service_account') {
    try {
      sa = parseServiceAccount(credential)
    } catch (err) {
      throw createError({ statusCode: 400, statusMessage: (err as Error).message })
    }
  }

  const limit = Math.min(Math.max(Math.floor(body?.limit ?? SHEETS_MAX_ROWS) || SHEETS_MAX_ROWS, 1), SHEETS_MAX_ROWS)
  const base = `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}`

  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (sa) headers.Authorization = `Bearer ${await accessToken(sa)}`
    /** Append the API key when that is the auth path (no-op for a service account). */
    const withKey = (url: string) => (sa ? url : `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(credential)}`)

    const readMeta = async (): Promise<{ title: string; tabs: SheetTabResult[] }> => {
      const raw = (await $fetch<unknown>(withKey(`${base}?fields=${encodeURIComponent(META_FIELDS)}`), { headers })) as {
        properties?: { title?: string }
        sheets?: { properties?: Record<string, unknown> }[]
      }
      return { title: raw?.properties?.title ?? '', tabs: mapSheetTabs(raw) }
    }

    if (op === 'tabs') {
      const { title, tabs } = await readMeta()
      return { spreadsheetId, title, tabs }
    }

    // Resolve WHAT to read. With neither a tab nor a range the first visible tab
    // is the only sane default — and it makes ctx.data.sheet({ spreadsheet })
    // work without the caller knowing the file's tab names.
    let title = ''
    let a1 = buildA1Range(body?.sheet, body?.range)
    if (!a1) {
      const meta = await readMeta()
      title = meta.title
      const first = firstVisibleTab(meta.tabs)
      if (!first) throw createError({ statusCode: 400, statusMessage: 'This spreadsheet has no readable tabs' })
      // Push the row cap into the range: reading a whole tab that holds hundreds
      // of thousands of rows only to slice it afterwards wastes the whole payload.
      // +1 leaves room for the header row the mapper consumes.
      a1 = `${quoteSheetTitle(first.title)}!1:${Math.min(limit + 1, 1_000_000)}`
    }

    const qs = new URLSearchParams({
      majorDimension: 'ROWS',
      // Numbers/booleans arrive as JSON numbers/booleans instead of display
      // strings, so a widget can chart a column without parsing it back…
      valueRenderOption: 'UNFORMATTED_VALUE',
      // …except dates, which unformatted are Lotus-style serial numbers nobody
      // wants; the spreadsheet's own formatted string is the useful form.
      dateTimeRenderOption: 'FORMATTED_STRING'
    })
    const url = withKey(`${base}/values/${encodeURIComponent(a1)}?${qs.toString()}`)
    const res = (await $fetch<unknown>(url, { headers })) as { range?: string; values?: unknown[][] }

    const table = mapSheetValues(res?.values, { header: body?.header, limit })
    const resolvedRange = res?.range ?? a1
    // values.get echoes a fully-qualified range; the part before '!' is the tab
    // that was actually read (which the caller may never have named).
    const sheetName = resolvedRange.includes('!')
      ? resolvedRange.slice(0, resolvedRange.lastIndexOf('!')).replace(/^'|'$/g, '').replace(/''/g, "'")
      : ''
    // `title` is only known when this call already had to read metadata (no tab
    // was named); omit it rather than shipping an empty string a widget would
    // render as a blank heading.
    return {
      spreadsheetId,
      ...(title ? { title } : {}),
      ...(sheetName ? { sheet: sheetName } : {}),
      range: resolvedRange,
      ...table
    }
  } catch (err) {
    // Re-throw our own createError (the 502/400 above) untouched.
    const own = err as { statusMessage?: string }
    if (own?.statusMessage?.includes('no access token') || own?.statusMessage?.includes('no readable tabs')) throw err
    const { statusCode, statusMessage } = googleSheetsError(err, mode)
    throw createError({ statusCode, statusMessage })
  }
})
