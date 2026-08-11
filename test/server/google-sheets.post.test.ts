// @vitest-environment node
//
// Unit tests for the Google Sheets REST proxy
// `server/api/connections/google-sheets.post.ts`. Like the other fetch-based
// connector proxies it's a Nitro h3 handler depending on auto-imported globals
// (`defineEventHandler`, `readBody`, `createError`, `$fetch`), installed on
// `globalThis` before the handler is dynamically imported. No SDK — the OAuth
// token mint and the Sheets reads are all mocked $fetch calls, with a REAL
// throwaway RSA key so the RS256 signing path runs for real.
//
// What matters here and nowhere else: which URL is called for which credential
// (Bearer token vs ?key=), that the read-only scope is the one requested, and
// that a request naming no tab resolves the first one instead of guessing.

import { generateKeyPairSync } from 'node:crypto'
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { clearGoogleTokenCache } from '~~/server/utils/googleAuth'

let bodyToReturn: unknown
const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/google-sheets.post')
  handler = mod.default as unknown as Handler
})

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
})
const saJson = JSON.stringify({ client_email: 'bot@proj.iam.gserviceaccount.com', private_key: privateKey })

beforeEach(() => {
  fetchMock.mockReset()
  clearGoogleTokenCache()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown
const call = (body: Record<string, unknown>) => {
  bodyToReturn = body
  return handler(fakeEvent())
}

const tokenResponse = { access_token: 'tok-1', expires_in: 3600 }
const valuesResponse = {
  range: "'Budget'!A1:C4",
  values: [
    ['Month', 'Amount'],
    ['Jan', 1200],
    ['Feb', 950]
  ]
}
const metaResponse = {
  properties: { title: 'Household' },
  sheets: [{ properties: { sheetId: 0, title: 'Budget', index: 0, sheetType: 'GRID' } }]
}

describe('google-sheets proxy — input guards', () => {
  it('requires a credential and a spreadsheet before any network call', async () => {
    await expect(call({ spreadsheet: 'x' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(call({ credential: 'AIza' })).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an unusable service-account paste with the download instructions', async () => {
    await expect(call({ credential: '{"client_email":"a@b.c"}', spreadsheet: 'id' })).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('private_key')
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts a full Sheets URL in place of the id', async () => {
    fetchMock.mockResolvedValueOnce(valuesResponse)
    const res = (await call({
      credential: 'AIzaKey',
      spreadsheet: 'https://docs.google.com/spreadsheets/d/1AbC_id/edit#gid=0',
      range: 'A1:C4'
    })) as { spreadsheetId: string }
    expect(res.spreadsheetId).toBe('1AbC_id')
    expect(fetchMock.mock.calls[0]![0]).toContain('/v4/spreadsheets/1AbC_id/values/')
  })
})

describe('google-sheets proxy — API-key path', () => {
  it('sends the key as ?key= and no Authorization header', async () => {
    fetchMock.mockResolvedValueOnce(valuesResponse)
    await call({ credential: 'AIzaKey', spreadsheet: 'id', sheet: 'Budget', range: 'A1:C4' })
    const [url, opts] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }]
    expect(url).toContain('key=AIzaKey')
    expect(url).toContain(encodeURIComponent("'Budget'!A1:C4"))
    expect(url).toContain('valueRenderOption=UNFORMATTED_VALUE')
    expect(url).toContain('dateTimeRenderOption=FORMATTED_STRING')
    expect(opts.headers.Authorization).toBeUndefined()
  })

  it('normalizes the values into a table and echoes the resolved tab/range', async () => {
    fetchMock.mockResolvedValueOnce(valuesResponse)
    const res = (await call({ credential: 'AIzaKey', spreadsheet: 'id', range: "'Budget'!A1:C4" })) as {
      columns: string[]
      rows: Record<string, unknown>[]
      rowCount: number
      sheet: string
      range: string
    }
    expect(res.columns).toEqual(['Month', 'Amount'])
    expect(res.rows).toEqual([{ Month: 'Jan', Amount: 1200 }, { Month: 'Feb', Amount: 950 }])
    expect(res.rowCount).toBe(2)
    // Unquoted, so it can be passed straight back as `sheet`.
    expect(res.sheet).toBe('Budget')
    expect(res.range).toBe("'Budget'!A1:C4")
  })

  it('maps a 403 to the sharing fix that matches an API key', async () => {
    fetchMock.mockRejectedValueOnce({ statusCode: 403, data: { error: { code: 403, message: 'denied' } } })
    await expect(call({ credential: 'AIzaKey', spreadsheet: 'id', range: 'A1:B2' })).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringMatching(/anyone with the link/i)
    })
  })
})

describe('google-sheets proxy — service-account path', () => {
  it('mints a readonly-scoped token, sends it as a Bearer, and caches it across calls', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse)
      .mockResolvedValueOnce(valuesResponse)
      .mockResolvedValueOnce(valuesResponse)

    await call({ credential: saJson, spreadsheet: 'id', range: 'A1:C4' })
    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, { body: string }]
    expect(tokenUrl).toBe('https://oauth2.googleapis.com/token')
    const assertion = new URLSearchParams(tokenOpts.body).get('assertion')!
    const claims = JSON.parse(Buffer.from(assertion.split('.')[1]!, 'base64url').toString())
    expect(claims.scope).toBe('https://www.googleapis.com/auth/spreadsheets.readonly')

    const [readUrl, readOpts] = fetchMock.mock.calls[1] as [string, { headers: Record<string, string> }]
    expect(readOpts.headers.Authorization).toBe('Bearer tok-1')
    expect(readUrl).not.toContain('key=')

    // Second read: the token cache means no second signature/exchange.
    await call({ credential: saJson, spreadsheet: 'id', range: 'A1:C4' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('maps a 403 to the share-with-the-service-account fix', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse)
      .mockRejectedValueOnce({ statusCode: 403, data: { error: { code: 403, message: 'denied' } } })
    await expect(call({ credential: saJson, spreadsheet: 'id', range: 'A1:B2' })).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringMatching(/client_email/)
    })
  })

  it('surfaces an OAuth rejection as a credential problem, not an upstream 502', async () => {
    fetchMock.mockRejectedValueOnce({
      statusCode: 400,
      data: { error: 'invalid_grant', error_description: 'Invalid JWT Signature' }
    })
    await expect(call({ credential: saJson, spreadsheet: 'id', range: 'A1:B2' })).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('invalid_grant')
    })
  })
})

describe('google-sheets proxy — resolving the tab', () => {
  it('reads the first tab when neither sheet nor range is given, bounding it by limit', async () => {
    fetchMock.mockResolvedValueOnce(metaResponse).mockResolvedValueOnce(valuesResponse)
    const res = (await call({ credential: 'AIzaKey', spreadsheet: 'id', limit: 100 })) as { title: string }
    const metaUrl = fetchMock.mock.calls[0]![0] as string
    expect(metaUrl).toContain('fields=')
    const readUrl = fetchMock.mock.calls[1]![0] as string
    // Header row + the 100 requested rows.
    expect(readUrl).toContain(encodeURIComponent("'Budget'!1:101"))
    expect(res.title).toBe('Household')
  })

  it('says so plainly when the file has no readable tab', async () => {
    fetchMock.mockResolvedValueOnce({ properties: { title: 'Empty' }, sheets: [] })
    await expect(call({ credential: 'AIzaKey', spreadsheet: 'id' })).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringMatching(/no readable tabs/i)
    })
  })

  it('op:tabs lists the tabs without reading a single cell', async () => {
    fetchMock.mockResolvedValueOnce(metaResponse)
    const res = (await call({ credential: 'AIzaKey', spreadsheet: 'id', op: 'tabs' })) as {
      title: string
      tabs: { title: string }[]
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).not.toContain('/values/')
    expect(res.title).toBe('Household')
    expect(res.tabs).toEqual([{ title: 'Budget', sheetId: 0, index: 0 }])
  })
})
