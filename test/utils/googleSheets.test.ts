// @vitest-environment node
//
// Pure-logic tests for the Google Sheets connector: the server-side helpers in
// server/utils/googleSheets.ts (spreadsheet-id parser, A1 range builder, the
// ragged values → {columns, rows} mapper, the tab mapper, the mode-aware error
// mapper), the generic Google service-account machinery it shares with BigQuery
// (server/utils/googleAuth.ts — scope-keyed token cache, RS256 signing round-trip
// verified against a throwaway RSA key), and the browser-safe adapter shape +
// transport in app/connections/providers/google-sheets.ts. The REST round-trip is
// covered by the proxy test; everything deterministic lives here.

import { createVerify, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GOOGLE_TOKEN_URL,
  b64url,
  buildServiceAccountClaims,
  clearGoogleTokenCache,
  getCachedGoogleToken,
  looksLikeServiceAccountJson,
  setCachedGoogleToken,
  signServiceAccountJwt
} from '~~/server/utils/googleAuth'
import {
  SHEETS_MAX_ROWS,
  SHEETS_SCOPE,
  buildA1Range,
  columnLetter,
  buildColumns,
  firstVisibleTab,
  googleSheetsError,
  mapSheetTabs,
  mapSheetValues,
  parseSpreadsheetId,
  quoteSheetTitle
} from '~~/server/utils/googleSheets'
import { googleSheets } from '~/connections/providers/google-sheets'

describe('parseSpreadsheetId', () => {
  it('accepts a raw id and extracts one from any Sheets URL', () => {
    expect(parseSpreadsheetId('1AbC-dEf_123')).toBe('1AbC-dEf_123')
    expect(parseSpreadsheetId('  1AbC-dEf_123 ')).toBe('1AbC-dEf_123')
    expect(parseSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbC-dEf_123/edit#gid=0')).toBe('1AbC-dEf_123')
    expect(parseSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbC-dEf_123/edit?usp=sharing')).toBe(
      '1AbC-dEf_123'
    )
  })

  it('rejects empty input and anything that is neither an id nor a Sheets URL', () => {
    expect(() => parseSpreadsheetId('')).toThrow(/required/i)
    expect(() => parseSpreadsheetId('https://example.com/not-a-sheet')).toThrow(/spreadsheet id or URL/i)
    expect(() => parseSpreadsheetId('has spaces')).toThrow(/spreadsheet id or URL/i)
  })
})

describe('A1 addressing', () => {
  it('quotes tab titles, doubling embedded single quotes', () => {
    expect(quoteSheetTitle('Budget')).toBe("'Budget'")
    expect(quoteSheetTitle("Bob's data")).toBe("'Bob''s data'")
  })

  it('joins tab + range, keeps an already-qualified range, and returns null for neither', () => {
    expect(buildA1Range('Sheet1', 'A1:D10')).toBe("'Sheet1'!A1:D10")
    expect(buildA1Range('Ignored', 'Other!A1:D10')).toBe('Other!A1:D10')
    expect(buildA1Range('My Tab', undefined)).toBe("'My Tab'")
    expect(buildA1Range(undefined, 'A1:D10')).toBe('A1:D10')
    // Neither given: the caller resolves the first tab from metadata instead.
    expect(buildA1Range(undefined, undefined)).toBeNull()
    expect(buildA1Range('  ', '  ')).toBeNull()
  })
})

describe('columnLetter / buildColumns', () => {
  it('numbers columns the way a spreadsheet does', () => {
    expect(columnLetter(0)).toBe('A')
    expect(columnLetter(25)).toBe('Z')
    expect(columnLetter(26)).toBe('AA')
    expect(columnLetter(51)).toBe('AZ')
    expect(columnLetter(52)).toBe('BA')
  })

  it('falls back to the letter for a blank header and de-duplicates repeats', () => {
    expect(buildColumns(['Month', '', 'Month', null], 4)).toEqual(['Month', 'B', 'Month_2', 'D'])
  })

  it('uses letters throughout when there is no header row', () => {
    expect(buildColumns(undefined, 3)).toEqual(['A', 'B', 'C'])
  })
})

describe('mapSheetValues', () => {
  const values = [
    ['Month', 'Amount', 'Paid'],
    ['Jan', 1200, true],
    ['Feb', 950], // ragged: trailing empty cells are omitted upstream
    ['Mar', '', false]
  ]

  it('takes the first row as the header and keys rows by column name', () => {
    const t = mapSheetValues(values)
    expect(t.columns).toEqual(['Month', 'Amount', 'Paid'])
    expect(t.rowCount).toBe(3)
    expect(t.rows[0]).toEqual({ Month: 'Jan', Amount: 1200, Paid: true })
  })

  it('nulls empty and omitted cells so every row is rectangular', () => {
    const t = mapSheetValues(values)
    expect(t.rows[1]).toEqual({ Month: 'Feb', Amount: 950, Paid: null })
    expect(t.rows[2]).toEqual({ Month: 'Mar', Amount: null, Paid: false })
  })

  it('header:false keeps every row as data and names columns by letter', () => {
    const t = mapSheetValues(values, { header: false })
    expect(t.columns).toEqual(['A', 'B', 'C'])
    expect(t.rowCount).toBe(4)
    expect(t.rows[0]).toEqual({ A: 'Month', B: 'Amount', C: 'Paid' })
  })

  it('sizes the table on the WIDEST row, so a short header cannot truncate data', () => {
    const t = mapSheetValues([['A only'], ['x', 'y', 'z']])
    expect(t.columns).toEqual(['A only', 'B', 'C'])
    expect(t.rows[0]).toEqual({ 'A only': 'x', B: 'y', C: 'z' })
  })

  it('caps rows at the requested limit and at the hard ceiling', () => {
    expect(mapSheetValues(values, { limit: 1 }).rowCount).toBe(1)
    const many = [['h'], ...Array.from({ length: SHEETS_MAX_ROWS + 10 }, (_, i) => [i])]
    expect(mapSheetValues(many, { limit: SHEETS_MAX_ROWS * 2 }).rowCount).toBe(SHEETS_MAX_ROWS)
  })

  it('returns an empty table for an empty/absent range instead of throwing', () => {
    expect(mapSheetValues(undefined)).toEqual({ columns: [], rows: [], rowCount: 0 })
    expect(mapSheetValues([])).toEqual({ columns: [], rows: [], rowCount: 0 })
    expect(mapSheetValues([[]])).toEqual({ columns: [], rows: [], rowCount: 0 })
  })
})

describe('mapSheetTabs / firstVisibleTab', () => {
  const raw = {
    sheets: [
      { properties: { sheetId: 7, title: 'Second', index: 1, sheetType: 'GRID', gridProperties: { rowCount: 10, columnCount: 3 } } },
      { properties: { sheetId: 0, title: 'First', index: 0, sheetType: 'GRID', hidden: true } },
      { properties: { sheetId: 9, title: 'A chart', index: 2, sheetType: 'OBJECT' } },
      { properties: { index: 3 } }
    ]
  }

  it('keeps grid tabs only, in tab-bar order, with the grid size when present', () => {
    const tabs = mapSheetTabs(raw)
    expect(tabs.map((t) => t.title)).toEqual(['First', 'Second'])
    expect(tabs[1]).toEqual({ title: 'Second', sheetId: 7, index: 1, rowCount: 10, columnCount: 3 })
    expect(tabs[0]!.hidden).toBe(true)
  })

  it('prefers the first VISIBLE tab as the default read target', () => {
    expect(firstVisibleTab(mapSheetTabs(raw))?.title).toBe('Second')
    expect(firstVisibleTab([])).toBeNull()
  })

  it('tolerates a missing/!array sheets field', () => {
    expect(mapSheetTabs(undefined)).toEqual([])
    expect(mapSheetTabs({})).toEqual([])
  })
})

describe('googleSheetsError', () => {
  it('surfaces an OAuth token-endpoint rejection with its description', () => {
    const res = googleSheetsError({
      statusCode: 400,
      data: { error: 'invalid_grant', error_description: 'Invalid JWT' }
    })
    expect(res.statusCode).toBe(400)
    expect(res.statusMessage).toContain('invalid_grant')
    expect(res.statusMessage).toContain('Invalid JWT')
  })

  it('points a 403/404 at the fix that matches the credential in use', () => {
    const sa = googleSheetsError({ statusCode: 403, data: { error: { code: 403, message: 'caller lacks permission' } } })
    expect(sa.statusMessage).toMatch(/client_email/)
    const key = googleSheetsError(
      { statusCode: 403, data: { error: { code: 403, message: 'caller lacks permission' } } },
      'api_key'
    )
    expect(key.statusMessage).toMatch(/anyone with the link/i)
    expect(googleSheetsError({ statusCode: 404, data: { error: { code: 404, message: 'not found' } } }).statusMessage)
      .toMatch(/client_email/)
    expect(googleSheetsError({ statusCode: 404, data: { error: { code: 404, message: 'not found' } } }, 'api_key').statusMessage)
      .toMatch(/link can view/i)
  })

  it('teaches A1 notation on an unparseable range, and defaults to 502 upstream', () => {
    const res = googleSheetsError({
      statusCode: 400,
      data: { error: { code: 400, message: 'Unable to parse range: Sheet1!!' } }
    })
    expect(res.statusCode).toBe(400)
    expect(res.statusMessage).toMatch(/A1 notation/)
    expect(googleSheetsError(new Error('boom\nstack')).statusCode).toBe(502)
  })
})

describe('google service-account auth (shared with BigQuery)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
  const sa = { client_email: 'bot@proj.iam.gserviceaccount.com', private_key: privateKey }

  beforeEach(() => clearGoogleTokenCache())
  afterEach(() => clearGoogleTokenCache())

  it('tells a pasted key file apart from an API key by shape', () => {
    expect(looksLikeServiceAccountJson('  {"client_email":"a@b.c"}')).toBe(true)
    expect(looksLikeServiceAccountJson('AIzaSyExampleKey')).toBe(false)
    expect(looksLikeServiceAccountJson('')).toBe(false)
  })

  it('requests ONLY the read-only spreadsheets scope — the real write boundary', () => {
    expect(SHEETS_SCOPE).toBe('https://www.googleapis.com/auth/spreadsheets.readonly')
    expect(buildServiceAccountClaims(sa.client_email, SHEETS_SCOPE, 1_000)).toEqual({
      iss: sa.client_email,
      scope: SHEETS_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: 1_000,
      exp: 4_600
    })
  })

  it('signs a JWT that verifies against the key, over the exact header.claims input', () => {
    const jwt = signServiceAccountJwt(sa, SHEETS_SCOPE, 1_000)
    const [header, claims, signature] = jwt.split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString()).scope).toBe(SHEETS_SCOPE)
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${header}.${claims}`)
    expect(verifier.verify(publicKey, Buffer.from(signature!, 'base64url'))).toBe(true)
    expect(b64url('x')).toBe('eA')
  })

  it('caches per (account, scope) so one connector never reuses another scope’s token', () => {
    setCachedGoogleToken('a@b.c', SHEETS_SCOPE, 'sheets-tok', 1_000_000)
    expect(getCachedGoogleToken('a@b.c', SHEETS_SCOPE, 1_000_000 + 49 * 60_000)).toBe('sheets-tok')
    expect(getCachedGoogleToken('a@b.c', SHEETS_SCOPE, 1_000_000 + 51 * 60_000)).toBeNull()
    setCachedGoogleToken('a@b.c', SHEETS_SCOPE, 'sheets-tok')
    expect(getCachedGoogleToken('a@b.c', 'https://www.googleapis.com/auth/bigquery.readonly')).toBeNull()
    expect(getCachedGoogleToken('other@b.c', SHEETS_SCOPE)).toBeNull()
  })
})

describe('google-sheets adapter shape', () => {
  it('is a spreadsheet venue that exposes the sheet capability, not a query one', () => {
    expect(googleSheets.id).toBe('google_sheets')
    expect(googleSheets.requiresKey).toBe(true)
    expect(googleSheets.scopes).toEqual(['data'])
    expect(typeof googleSheets.fetchSheet).toBe('function')
    expect(typeof googleSheets.listSheetTabs).toBe('function')
    expect(googleSheets.query).toBeUndefined()
    expect(googleSheets.description).toMatch(/readonly/i)
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => googleSheets.fetchHistory({ symbol: 'x' }, null)).toThrow(/spreadsheet/i)
    const onError = vi.fn()
    const unsub = googleSheets.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/ctx\.data\.sheet/))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('google-sheets adapter transport', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  const conn = { providerId: 'google_sheets', apiKey: 'AIzaKey', meta: { spreadsheet: 'default-id' } }

  it('validate() rejects an empty credential and an unusable key file before any network call', async () => {
    const fetchMock = vi.fn()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(googleSheets.validate!({ apiKey: '', meta: {} })).rejects.toThrow(/service-account JSON|API key/i)
    await expect(googleSheets.validate!({ apiKey: '{oops', meta: {} })).rejects.toThrow(/JSON key file/i)
    await expect(googleSheets.validate!({ apiKey: '{"client_email":"a@b.c"}', meta: {} })).rejects.toThrow(/private_key/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('validate() accepts a bare API key with no default file (nothing to prove it against)', async () => {
    const fetchMock = vi.fn()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(googleSheets.validate!({ apiKey: 'AIzaKey', meta: {} })).resolves.toEqual({ accounts: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('validate() proves a default spreadsheet by reading its tab list', async () => {
    const fetchMock = vi.fn(async () => ({ spreadsheetId: 'x', title: 'T', tabs: [] }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await googleSheets.validate!({ apiKey: 'AIzaKey', meta: { spreadsheet: 'x' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/google-sheets')
    expect(opts.body).toMatchObject({ credential: 'AIzaKey', spreadsheet: 'x', op: 'tabs' })
  })

  it('fetchSheet() forwards the credential and the whole address to the proxy', async () => {
    const fetchMock = vi.fn(async () => ({ columns: [], rows: [], rowCount: 0, spreadsheetId: 'id' }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await googleSheets.fetchSheet!(
      { spreadsheet: 'other-id', sheet: 'Tab', range: 'A1:C9', header: false, limit: 5 },
      conn
    )
    const [, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(opts.body).toEqual({
      credential: 'AIzaKey',
      op: 'values',
      spreadsheet: 'other-id',
      sheet: 'Tab',
      range: 'A1:C9',
      header: false,
      limit: 5
    })
  })

  it('falls back to the connection’s default spreadsheet, and says so when there is none', async () => {
    const fetchMock = vi.fn(async () => ({ columns: [], rows: [], rowCount: 0, spreadsheetId: 'default-id' }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await googleSheets.fetchSheet!({}, conn)
    const [, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(opts.body.spreadsheet).toBe('default-id')

    expect(() => googleSheets.fetchSheet!({}, { providerId: 'google_sheets', apiKey: 'k', meta: {} })).toThrow(
      /No spreadsheet given/
    )
  })

  it('listSheetTabs() unwraps the proxy’s tabs array (and tolerates an empty reply)', async () => {
    const tabs = [{ title: 'One', sheetId: 0, index: 0 }]
    const fetchMock = vi.fn(async () => ({ spreadsheetId: 'default-id', title: 'Book', tabs }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(googleSheets.listSheetTabs!({}, conn)).resolves.toEqual(tabs)
    ;(globalThis as Record<string, unknown>).$fetch = vi.fn(async () => ({}))
    await expect(googleSheets.listSheetTabs!({}, conn)).resolves.toEqual([])
  })

  it('refuses every read without a connection rather than calling the proxy blind', async () => {
    const fetchMock = vi.fn()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    expect(() => googleSheets.fetchSheet!({ spreadsheet: 'x' }, null)).toThrow(/Connect Google Sheets/)
    await expect(googleSheets.listSheetTabs!({ spreadsheet: 'x' }, null)).rejects.toThrow(/Connect Google Sheets/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
