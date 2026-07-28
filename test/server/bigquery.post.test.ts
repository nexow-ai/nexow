// @vitest-environment node
//
// Unit tests for the BigQuery REST proxy
// `server/api/connections/bigquery.post.ts`. Like the other fetch-based connector
// proxies it's a Nitro h3 handler depending on auto-imported globals
// (`defineEventHandler`, `readBody`, `createError`, `$fetch`), installed on
// `globalThis` before the handler is dynamically imported. No driver — the OAuth
// token mint and the queries call are both mocked $fetch calls, with a REAL
// throwaway RSA key so the RS256 signing path runs for real.

import { generateKeyPairSync } from 'node:crypto'
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { clearBigqueryTokenCache } from '~~/server/utils/bigquery'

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
  const mod = await import('~~/server/api/connections/bigquery.post')
  handler = mod.default as unknown as Handler
})

// A real throwaway key so signBigqueryJwt exercises the actual crypto path.
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
})
const saJson = JSON.stringify({ client_email: 'bot@proj.iam.gserviceaccount.com', private_key: privateKey })

beforeEach(() => {
  fetchMock.mockReset()
  clearBigqueryTokenCache()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown
const validBody = (over: Record<string, unknown> = {}) => ({
  projectId: 'proj',
  serviceAccountJson: saJson,
  dataset: 'research',
  sql: 'SELECT 1',
  ...over
})

const tokenResponse = { access_token: 'tok-1', expires_in: 3600 }
const completedResponse = {
  jobComplete: true,
  schema: { fields: [{ name: 'n', type: 'INTEGER' }] },
  rows: [{ f: [{ v: '1' }] }]
}

describe('POST /api/connections/bigquery', () => {
  it('mints a readonly-scoped token via jwt-bearer, then queries and maps the result', async () => {
    bodyToReturn = validBody()
    fetchMock.mockResolvedValueOnce(tokenResponse)
    fetchMock.mockResolvedValueOnce(completedResponse)

    const res = await handler(fakeEvent())
    expect(res).toEqual({ columns: ['n'], rows: [{ n: 1 }], rowCount: 1 })

    // 1st call: the OAuth exchange, carrying a signed JWT assertion.
    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, { method: string; body: string }]
    expect(tokenUrl).toBe('https://oauth2.googleapis.com/token')
    const form = new URLSearchParams(tokenOpts.body)
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const claims = JSON.parse(Buffer.from(form.get('assertion')!.split('.')[1]!, 'base64url').toString())
    expect(claims.iss).toBe('bot@proj.iam.gserviceaccount.com')
    expect(claims.scope).toBe('https://www.googleapis.com/auth/bigquery.readonly')

    // 2nd call: the query, bearer-authed, read-only body shape.
    const [queryUrl, queryOpts] = fetchMock.mock.calls[1] as [
      string,
      { headers: Record<string, string>; body: Record<string, unknown> }
    ]
    expect(queryUrl).toBe('https://bigquery.googleapis.com/bigquery/v2/projects/proj/queries')
    expect(queryOpts.headers.Authorization).toBe('Bearer tok-1')
    expect(queryOpts.body).toMatchObject({
      query: 'SELECT 1',
      useLegacySql: false,
      defaultDataset: { projectId: 'proj', datasetId: 'research' }
    })
    expect(queryOpts.body.maxResults).toBeGreaterThan(0)
  })

  it('reuses the cached token for a second query (one OAuth exchange, two queries)', async () => {
    bodyToReturn = validBody()
    fetchMock.mockResolvedValueOnce(tokenResponse)
    fetchMock.mockResolvedValueOnce(completedResponse)
    await handler(fakeEvent())

    fetchMock.mockResolvedValueOnce(completedResponse)
    await handler(fakeEvent())

    const urls = fetchMock.mock.calls.map((c) => c[0] as string)
    expect(urls.filter((u) => u.includes('oauth2'))).toHaveLength(1)
    expect(urls.filter((u) => u.includes('/queries'))).toHaveLength(2)
  })

  it('long-polls getQueryResults when the job is not complete, carrying the location', async () => {
    bodyToReturn = validBody()
    fetchMock.mockResolvedValueOnce(tokenResponse)
    fetchMock.mockResolvedValueOnce({ jobComplete: false, jobReference: { jobId: 'job-1', location: 'EU' } })
    fetchMock.mockResolvedValueOnce(completedResponse)

    const res = await handler(fakeEvent())
    expect(res).toEqual({ columns: ['n'], rows: [{ n: 1 }], rowCount: 1 })
    const [pollUrl] = fetchMock.mock.calls[2] as [string]
    expect(pollUrl).toContain('/queries/job-1?')
    expect(pollUrl).toContain('location=EU')
    expect(pollUrl).toContain('timeoutMs=')
  })

  it('rejects a missing project / sql, a write, and an unusable key before any network call', async () => {
    for (const over of [
      { projectId: '' },
      { sql: '' },
      { sql: 'DELETE FROM d.t WHERE true' },
      { sql: 'SELECT 1; DROP TABLE d.t' },
      { serviceAccountJson: 'not json' },
      { serviceAccountJson: '{"client_email":"a@b.c"}' }
    ]) {
      bodyToReturn = validBody(over)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an OAuth rejection (bad/revoked key) to a friendly 400', async () => {
    bodyToReturn = validBody()
    fetchMock.mockRejectedValueOnce({
      statusCode: 400,
      data: { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('invalid_grant')
    })
  })

  it('maps a BigQuery 403 to a permissions message naming the roles to grant', async () => {
    bodyToReturn = validBody()
    fetchMock.mockResolvedValueOnce(tokenResponse)
    fetchMock.mockRejectedValueOnce({
      statusCode: 403,
      data: { error: { code: 403, message: 'Access Denied: Project proj' } }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('bigquery.dataViewer')
    })
  })
})
