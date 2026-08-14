// @vitest-environment node
//
// Pure-logic tests for the BigQuery connector: the server-side helpers in
// server/utils/bigquery.ts (service-account parser, RS256 JWT claims + signing —
// round-trip verified against a throwaway RSA key minted in-test, token cache,
// read-only SQL guard, the schema.fields + f/v row mapper, error mapper) and the
// browser-safe adapter shape + transport in
// app/connections/providers/bigquery.ts. Registry / catalog / direct wiring is
// merged by the orchestrator and asserted elsewhere. The REST round-trip is
// covered by the proxy test; everything deterministic lives here.

import { createVerify, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GOOGLE_TOKEN_URL, b64url, parseServiceAccount } from '~~/server/utils/googleAuth'
import {
  BIGQUERY_MAX_ROWS,
  BIGQUERY_SCOPE,
  buildBigqueryClaims,
  clearBigqueryTokenCache,
  getCachedBigqueryToken,
  isReadOnlyBigquerySql,
  mapBigqueryResult,
  setCachedBigqueryToken,
  signBigqueryJwt,
  bigqueryError
} from '~~/server/utils/bigquery'
import { bigquery } from '~/connections/providers/bigquery'

describe('isReadOnlyBigquerySql', () => {
  it('accepts SELECT and WITH (any case / leading whitespace / trailing semicolon)', () => {
    expect(isReadOnlyBigquerySql('SELECT 1')).toBe(true)
    expect(isReadOnlyBigquerySql('  select * from `p.d.t`')).toBe(true)
    expect(isReadOnlyBigquerySql('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true)
    expect(isReadOnlyBigquerySql('select 1;')).toBe(true)
  })

  it('rejects DML/DDL/scripting — GoogleSQL writes all start elsewhere', () => {
    for (const sql of [
      'INSERT INTO d.t VALUES (1)',
      'update d.t set a = 1 where true',
      'DELETE FROM d.t WHERE true',
      'MERGE d.t USING d.s ON FALSE WHEN NOT MATCHED THEN INSERT ROW',
      'CREATE TABLE d.t (a INT64)',
      'DROP TABLE d.t',
      'TRUNCATE TABLE d.t',
      'ALTER TABLE d.t ADD COLUMN b INT64',
      'CALL d.proc()',
      'DECLARE x INT64',
      'BEGIN SELECT 1; END',
      'EXPORT DATA OPTIONS(uri="gs://x/*") AS SELECT 1'
    ]) {
      expect(isReadOnlyBigquerySql(sql), sql).toBe(false)
    }
  })

  it('rejects stacked statements and sees past leading comments (# included)', () => {
    expect(isReadOnlyBigquerySql('SELECT 1; DROP TABLE d.t')).toBe(false)
    expect(isReadOnlyBigquerySql('# c\nSELECT 1')).toBe(true)
    expect(isReadOnlyBigquerySql('-- c\nDELETE FROM d.t WHERE true')).toBe(false)
    expect(isReadOnlyBigquerySql('')).toBe(false)
  })
})

describe('parseServiceAccount', () => {
  const valid = JSON.stringify({
    type: 'service_account',
    client_email: 'bot@proj.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n'
  })

  it('extracts client_email + private_key from a pasted key file', () => {
    expect(parseServiceAccount(valid)).toEqual({
      client_email: 'bot@proj.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n'
    })
  })

  it('rejects non-JSON and key files missing either field, with download guidance', () => {
    expect(() => parseServiceAccount('not json')).toThrow(/JSON key file/i)
    expect(() => parseServiceAccount('{"private_key":"-----PRIVATE KEY-----"}')).toThrow(/client_email/)
    expect(() => parseServiceAccount('{"client_email":"a@b.c"}')).toThrow(/private_key/)
    expect(() => parseServiceAccount('{"client_email":"a@b.c","private_key":"not-pem"}')).toThrow(/private_key/)
  })
})

describe('JWT building + RS256 signing', () => {
  it('b64url encodes without padding using the URL-safe alphabet', () => {
    // 0xfb 0xff forces both '+' and '/' in standard base64 ('-' and '_' here).
    expect(b64url(Buffer.from([0xfb, 0xff]))).toBe('-_8')
    expect(b64url('ab')).toBe('YWI')
    expect(b64url('')).toBe('')
  })

  it('builds the claim set Google requires: iss/scope/aud/iat/exp(+1h)', () => {
    const claims = buildBigqueryClaims('bot@proj.iam.gserviceaccount.com', 1_700_000_000)
    expect(claims).toEqual({
      iss: 'bot@proj.iam.gserviceaccount.com',
      scope: BIGQUERY_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: 1_700_000_000,
      exp: 1_700_003_600
    })
    // The read-only scope IS the read-only boundary — never widen it.
    expect(BIGQUERY_SCOPE).toBe('https://www.googleapis.com/auth/bigquery.readonly')
  })

  it('signs a JWT that round-trip verifies against a throwaway RSA key', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    const jwt = signBigqueryJwt({ client_email: 'bot@p.iam.gserviceaccount.com', private_key: privateKey }, 1_700_000_000)

    const [header, claims, signature] = jwt.split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    const parsedClaims = JSON.parse(Buffer.from(claims!, 'base64url').toString())
    expect(parsedClaims.iss).toBe('bot@p.iam.gserviceaccount.com')
    expect(parsedClaims.exp - parsedClaims.iat).toBe(3600)

    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${header}.${claims}`)
    expect(verifier.verify(publicKey, Buffer.from(signature!, 'base64url'))).toBe(true)
  })
})

describe('token cache', () => {
  beforeEach(() => clearBigqueryTokenCache())

  it('returns a fresh token within the ~50min TTL and expires it after', () => {
    setCachedBigqueryToken('a@b.c', 'tok', 1_000_000)
    expect(getCachedBigqueryToken('a@b.c', 1_000_000 + 49 * 60_000)).toBe('tok')
    expect(getCachedBigqueryToken('a@b.c', 1_000_000 + 51 * 60_000)).toBeNull()
  })

  it('is keyed by client_email and empty for unknown accounts', () => {
    setCachedBigqueryToken('a@b.c', 'tok')
    expect(getCachedBigqueryToken('other@b.c')).toBeNull()
  })
})

describe('mapBigqueryResult', () => {
  it('maps schema.fields + f/v rows, coercing scalars by declared type', () => {
    const fields = [
      { name: 'sym', type: 'STRING' },
      { name: 'px', type: 'FLOAT' },
      { name: 'qty', type: 'INTEGER' },
      { name: 'live', type: 'BOOLEAN' }
    ]
    const rows = [
      { f: [{ v: 'BTCUSD' }, { v: '101.5' }, { v: '3' }, { v: 'true' }] },
      { f: [{ v: 'ETHUSD' }, { v: '20.25' }, { v: '7' }, { v: 'false' }] }
    ]
    expect(mapBigqueryResult(fields, rows)).toEqual({
      columns: ['sym', 'px', 'qty', 'live'],
      rows: [
        { sym: 'BTCUSD', px: 101.5, qty: 3, live: true },
        { sym: 'ETHUSD', px: 20.25, qty: 7, live: false }
      ],
      rowCount: 2
    })
  })

  it('keeps nulls null and stringifies REPEATED / RECORD cells as unwrapped JSON', () => {
    const fields = [
      { name: 'tags', type: 'STRING', mode: 'REPEATED' },
      { name: 'meta', type: 'RECORD' },
      { name: 'note', type: 'STRING' }
    ]
    const rows = [
      {
        f: [
          { v: [{ v: 'a' }, { v: 'b' }] },
          { v: { f: [{ v: '1' }, { v: 'x' }] } },
          { v: null }
        ]
      }
    ]
    const res = mapBigqueryResult(fields, rows as never)
    expect(res.rows[0]).toEqual({ tags: '["a","b"]', meta: '["1","x"]', note: null })
  })

  it('caps rows to maxRows and handles empty/absent rows', () => {
    const fields = [{ name: 'n', type: 'INTEGER' }]
    const rows = Array.from({ length: 5 }, (_, i) => ({ f: [{ v: String(i) }] }))
    expect(mapBigqueryResult(fields, rows, 3).rowCount).toBe(3)
    expect(mapBigqueryResult(fields, undefined)).toEqual({ columns: ['n'], rows: [], rowCount: 0 })
    expect(BIGQUERY_MAX_ROWS).toBeGreaterThan(0)
  })
})

describe('bigqueryError', () => {
  it('maps the OAuth endpoint shape to a service-account-key message', () => {
    const res = bigqueryError({ statusCode: 400, data: { error: 'invalid_grant', error_description: 'Invalid JWT' } })
    expect(res.statusCode).toBe(400)
    expect(res.statusMessage).toContain('invalid_grant')
    expect(res.statusMessage).toContain('Invalid JWT')
  })

  it('maps BigQuery API 401/403 to actionable credential/permission messages', () => {
    expect(
      bigqueryError({ statusCode: 401, data: { error: { code: 401, message: 'Login required' } } }).statusMessage
    ).toMatch(/service-account/i)
    expect(
      bigqueryError({ statusCode: 403, data: { error: { code: 403, message: 'Access Denied' } } }).statusMessage
    ).toMatch(/bigquery\.dataViewer/)
  })

  it('treats other 4xx (bad SQL) as the user’s to fix and defaults to 502 upstream', () => {
    expect(
      bigqueryError({ statusCode: 400, data: { error: { code: 400, message: 'Syntax error: Unexpected "FOO"' } } })
    ).toEqual({ statusCode: 400, statusMessage: 'Syntax error: Unexpected "FOO"' })
    expect(bigqueryError(new Error('boom\nstack')).statusCode).toBe(502)
  })
})

describe('bigquery adapter shape', () => {
  it('is a query-capable database venue whose description names the readonly scope', () => {
    expect(bigquery.id).toBe('bigquery')
    expect(bigquery.requiresKey).toBe(true)
    expect(bigquery.scopes).toEqual(['data'])
    expect(typeof bigquery.query).toBe('function')
    expect(bigquery.description).toMatch(/readonly/i)
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => bigquery.fetchHistory({ symbol: 'x' }, null)).toThrow(/database/i)
    const onError = vi.fn()
    const unsub = bigquery.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/ctx\.data\.query/))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('bigquery adapter transport', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  const saJson = JSON.stringify({
    client_email: 'bot@proj.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n'
  })

  it('validate() rejects a missing project and an unusable key before any network call', async () => {
    const fetchMock = vi.fn()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(bigquery.validate!({ apiKey: saJson, meta: {} })).rejects.toThrow(/project/i)
    await expect(bigquery.validate!({ apiKey: 'not json', meta: { projectId: 'p' } })).rejects.toThrow(/JSON key file/i)
    await expect(bigquery.validate!({ apiKey: '{"client_email":"a@b.c"}', meta: { projectId: 'p' } })).rejects.toThrow(
      /private_key/
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('query() forwards projectId + key + dataset to the proxy (database → dataset)', async () => {
    const fetchMock = vi.fn(async () => ({ columns: [], rows: [], rowCount: 0 }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const conn = { providerId: 'bigquery', apiKey: saJson, meta: { projectId: 'proj', dataset: 'research' } }
    await bigquery.query!({ sql: 'SELECT 1', database: 'override_ds', limit: 10 }, conn)
    const [url, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/bigquery')
    expect(opts.body).toMatchObject({
      projectId: 'proj',
      serviceAccountJson: saJson,
      dataset: 'override_ds',
      sql: 'SELECT 1',
      limit: 10
    })
  })

  it('query() rejects when the venue is not connected', () => {
    expect(() => bigquery.query!({ sql: 'SELECT 1' }, null)).toThrow(/connect/i)
  })
})
