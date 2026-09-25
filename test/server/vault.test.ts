// @vitest-environment node
//
// Unit tests for the cloud-mode secrets vault routes
// `server/api/vault/{set.post,list.get,delete.post,health.get}.ts`.
//
// Same harness as the connection-proxy tests: install the Nitro auto-imports
// (`defineEventHandler`, `createError`, `readBody`) on globalThis, then import
// the handlers dynamically. `#supabase/server` is mocked (the `#app/nuxt`
// precedent from generate.post.test.ts) so auth is test-controlled, and
// `serviceRoleClient` is replaced with an in-memory user_secrets table so the
// set → list → delete flow runs the REAL secretBox crypto end to end
// (NUXT_SECRETS_KEY is set before the lazy key derivation reads it).

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { FIELD_CAPS, MAX_BODY_BYTES, RATE_RULES, guardScope, isVaultSecretName } from '~~/server/utils/requestGuards'

interface SecretRow {
  user_id: string
  name: string
  ciphertext: string
  iv: string
  key_version: number
  updated_at: string
}

// ---- Auth + service-role mocks ------------------------------------------------
// vi.hoisted so the hoisted vi.mock factories close over the same objects the
// tests mutate per case.
const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))
// `noFingerprintColumn` simulates a database the key_fingerprint migration hasn't
// reached yet — the state deployed code can legitimately meet, since the operator
// applies migrations by hand.
const db = vi.hoisted(() => ({ rows: new Map<string, Record<string, unknown>>(), noFingerprintColumn: false }))
const MISSING_COLUMN = { code: '42703', message: 'column user_secrets.key_fingerprint does not exist' }

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

// The mobile app has no cookie — it sends `Authorization: Bearer <token>`.
// requestUserId resolves that through userIdFromBearerToken; here a token is
// accepted when the test registered it.
const bearer = vi.hoisted(() => ({ tokens: {} as Record<string, string> }))
vi.mock('~~/server/utils/widgetEmbed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetEmbed')>()),
  userIdFromBearerToken: async (token: string) => {
    const id = bearer.tokens[token]
    if (!id) throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
    return id
  }
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      if (table !== 'user_secrets') throw new Error(`unexpected table ${table}`)
      return {
        upsert: async (row: SecretRow) => {
          if (db.noFingerprintColumn && 'key_fingerprint' in row) return { error: MISSING_COLUMN }
          db.rows.set(`${row.user_id}:${row.name}`, row as unknown as Record<string, unknown>)
          return { error: null }
        },
        select: (cols: string) => ({
          eq: async (_col: string, uid: string) => {
            if (db.noFingerprintColumn && cols.includes('key_fingerprint')) return { data: null, error: MISSING_COLUMN }
            return {
              data: [...db.rows.values()].filter((r) => r.user_id === uid),
              error: null
            }
          }
        }),
        delete: () => ({
          eq: (_col: string, uid: string) => ({
            in: async (_c: string, names: string[]) => {
              for (const n of names) db.rows.delete(`${uid}:${n}`)
              return { error: null }
            }
          })
        })
      }
    }
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------
let bodyToReturn: unknown

beforeAll(() => {
  process.env.NUXT_SECRETS_KEY = 'vault-test-secret-material'
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<unknown>
let setSecret: Handler
let listSecrets: Handler
let deleteSecrets: Handler
let vaultHealth: Handler

beforeAll(async () => {
  setSecret = (await import('~~/server/api/vault/set.post')).default as unknown as Handler
  listSecrets = (await import('~~/server/api/vault/list.get')).default as unknown as Handler
  deleteSecrets = (await import('~~/server/api/vault/delete.post')).default as unknown as Handler
  vaultHealth = (await import('~~/server/api/vault/health.get')).default as unknown as Handler
})

beforeEach(() => {
  process.env.NUXT_SECRETS_KEY = 'vault-test-secret-material'
  authState.user = { sub: 'user-1' }
  db.rows.clear()
  db.noFingerprintColumn = false
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

/** A request from the mobile app: a Bearer header and no cookie session. */
function bearerEvent(token: string) {
  return { headers: new Headers({ authorization: `Bearer ${token}` }), context: {} } as unknown
}

function cfEvent(secret: string) {
  return { context: { cloudflare: { env: { NUXT_SECRETS_KEY: secret } } } } as unknown
}

describe('vault guard scope', () => {
  it('maps /api/vault/ routes to the vault scope', () => {
    expect(guardScope('/api/vault/set')).toBe('vault')
    expect(guardScope('/api/vault/delete?x=1')).toBe('vault')
  })
  it('has a rate rule and a body cap sized for one secret', () => {
    expect(RATE_RULES.vault.limit).toBeGreaterThan(0)
    expect(MAX_BODY_BYTES.vault).toBe(64 * 1024)
    expect(FIELD_CAPS.vaultValue).toBe(32 * 1024)
  })
})

describe('isVaultSecretName', () => {
  it('accepts connection ids and the BYOK name', () => {
    expect(isVaultSecretName('anthropic')).toBe(true)
    expect(isVaultSecretName('connection:abc-123')).toBe(true)
    expect(isVaultSecretName(`connection:${'a'.repeat(64)}`)).toBe(true)
  })
  it('rejects anything else', () => {
    expect(isVaultSecretName('')).toBe(false)
    expect(isVaultSecretName('anthropic2')).toBe(false)
    expect(isVaultSecretName('connection:')).toBe(false)
    expect(isVaultSecretName('connection:has space')).toBe(false)
    expect(isVaultSecretName(`connection:${'a'.repeat(65)}`)).toBe(false)
    expect(isVaultSecretName('user_id:other')).toBe(false)
    expect(isVaultSecretName(42)).toBe(false)
  })
})

describe('POST /api/vault/set + GET /api/vault/list', () => {
  it('round-trips secrets through real encryption', async () => {
    bodyToReturn = { name: 'connection:conn-1', value: 'venue-api-key' }
    expect(await setSecret(fakeEvent())).toEqual({ ok: true })
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-test' }
    expect(await setSecret(fakeEvent())).toEqual({ ok: true })

    // Stored rows are ciphertext, never plaintext.
    for (const row of db.rows.values()) {
      expect(String(row.ciphertext)).not.toContain('venue-api-key')
      expect(String(row.ciphertext)).not.toContain('sk-ant-test')
      expect(row.key_version).toBe(1)
    }

    const res = (await listSecrets(fakeEvent())) as { secrets: unknown[]; undecryptable: string[] }
    expect(res.undecryptable).toEqual([])
    expect(res.secrets).toEqual(
      expect.arrayContaining([
        { name: 'connection:conn-1', value: 'venue-api-key' },
        { name: 'anthropic', value: 'sk-ant-test' }
      ])
    )
    expect(res.secrets).toHaveLength(2)
  })

  it('upserts: re-setting a name replaces the value', async () => {
    bodyToReturn = { name: 'anthropic', value: 'old' }
    await setSecret(fakeEvent())
    bodyToReturn = { name: 'anthropic', value: 'new' }
    await setSecret(fakeEvent())

    const res = (await listSecrets(fakeEvent())) as { secrets: { name: string; value: string }[] }
    expect(res.secrets).toEqual([{ name: 'anthropic', value: 'new' }])
  })

  it('rejects invalid names with 400', async () => {
    for (const name of ['evil', 'connection:', 'connection:has space', `connection:${'a'.repeat(65)}`, undefined]) {
      bodyToReturn = { name, value: 'v' }
      await expect(setSecret(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(db.rows.size).toBe(0)
  })

  it('rejects a missing/empty/non-string value with 400 and an oversized one with 413', async () => {
    for (const value of [undefined, '', 42]) {
      bodyToReturn = { name: 'anthropic', value }
      await expect(setSecret(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    bodyToReturn = { name: 'anthropic', value: 'x'.repeat(FIELD_CAPS.vaultValue + 1) }
    await expect(setSecret(fakeEvent())).rejects.toMatchObject({ statusCode: 413 })
    expect(db.rows.size).toBe(0)
  })

  it('requires auth (401) and the vault key (503)', async () => {
    authState.user = null
    bodyToReturn = { name: 'anthropic', value: 'v' }
    await expect(setSecret(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
    await expect(listSecrets(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })

    authState.user = { sub: 'user-1' }
    process.env.NUXT_SECRETS_KEY = ''
    await expect(setSecret(fakeEvent())).rejects.toMatchObject({ statusCode: 503 })
    await expect(listSecrets(fakeEvent())).rejects.toMatchObject({ statusCode: 503 })
  })

  it('reads NUXT_SECRETS_KEY from the Cloudflare env binding when process.env is empty', async () => {
    process.env.NUXT_SECRETS_KEY = ''
    bodyToReturn = { name: 'connection:cf', value: '{"apiKey":"from-worker"}' }
    expect(await setSecret(cfEvent('vault-test-secret-material'))).toEqual({ ok: true })
    const res = (await listSecrets(cfEvent('vault-test-secret-material'))) as { secrets: { name: string; value: string }[] }
    expect(res.secrets).toEqual([{ name: 'connection:cf', value: '{"apiKey":"from-worker"}' }])
  })

  it('skips an undecryptable row (rotated key) and reports its name', async () => {
    bodyToReturn = { name: 'anthropic', value: 'still-good' }
    await setSecret(fakeEvent())
    // A row sealed under a different key: ciphertext that fails the GCM auth tag.
    db.rows.set('user-1:connection:stale', {
      user_id: 'user-1',
      name: 'connection:stale',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      iv: 'AAAAAAAAAAAAAAAA',
      key_version: 1,
      updated_at: new Date().toISOString()
    })

    const res = (await listSecrets(fakeEvent())) as { secrets: { name: string }[]; undecryptable: string[] }
    expect(res.undecryptable).toEqual(['connection:stale'])
    expect(res.secrets).toEqual([{ name: 'anthropic', value: 'still-good' }])
  })

  it('stamps the key fingerprint on every row it writes', async () => {
    const { keyFingerprint } = await import('~~/server/utils/secretBox')
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-1' }
    await setSecret(fakeEvent())

    const row = db.rows.get('user-1:anthropic') as { key_fingerprint?: string }
    expect(row.key_fingerprint).toBe(await keyFingerprint())
    expect(row.key_fingerprint).toMatch(/^[0-9a-f]{8}$/)
  })

  // The diagnosis that turns "the venue is rejecting us" into "this deployment has
  // the wrong key": which key wrote the row we can't read, vs which we hold.
  it('reports the deployment key and the keys that wrote the rows it cannot read', async () => {
    const { keyFingerprint } = await import('~~/server/utils/secretBox')
    bodyToReturn = { name: 'anthropic', value: 'still-good' }
    await setSecret(fakeEvent())
    db.rows.set('user-1:connection:from-other-deployment', {
      user_id: 'user-1',
      name: 'connection:from-other-deployment',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      iv: 'AAAAAAAAAAAAAAAA',
      key_version: 1,
      key_fingerprint: 'deadbeef',
      updated_at: new Date().toISOString()
    })

    const res = (await listSecrets(fakeEvent())) as {
      undecryptable: string[]
      keyFingerprint: string
      undecryptableFingerprints: string[]
    }
    expect(res.undecryptable).toEqual(['connection:from-other-deployment'])
    expect(res.undecryptableFingerprints).toEqual(['deadbeef'])
    expect(res.keyFingerprint).toBe(await keyFingerprint())
    // Different values ⇒ misconfiguration, not corruption. That distinction is the
    // whole payload.
    expect(res.keyFingerprint).not.toBe('deadbeef')
  })

  it('reports a pre-fingerprint row as "unknown" rather than inventing one', async () => {
    db.rows.set('user-1:connection:legacy', {
      user_id: 'user-1',
      name: 'connection:legacy',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      iv: 'AAAAAAAAAAAAAAAA',
      key_version: 1,
      key_fingerprint: null,
      updated_at: new Date().toISOString()
    })
    const res = (await listSecrets(fakeEvent())) as { undecryptableFingerprints: string[] }
    expect(res.undecryptableFingerprints).toEqual(['unknown'])
  })

  it('only lists the caller\'s rows', async () => {
    db.rows.set('user-2:anthropic', {
      user_id: 'user-2',
      name: 'anthropic',
      ciphertext: 'x',
      iv: 'y',
      key_version: 1,
      updated_at: new Date().toISOString()
    })
    const res = (await listSecrets(fakeEvent())) as { secrets: unknown[]; undecryptable: string[] }
    expect(res.secrets).toEqual([])
    expect(res.undecryptable).toEqual([])
  })
})

describe('POST /api/vault/delete', () => {
  it('removes the named rows and leaves the rest', async () => {
    bodyToReturn = { name: 'connection:a', value: '1' }
    await setSecret(fakeEvent())
    bodyToReturn = { name: 'connection:b', value: '2' }
    await setSecret(fakeEvent())

    bodyToReturn = { names: ['connection:a', 'connection:never-existed'] }
    expect(await deleteSecrets(fakeEvent())).toEqual({ ok: true })

    const res = (await listSecrets(fakeEvent())) as { secrets: { name: string }[] }
    expect(res.secrets).toEqual([{ name: 'connection:b', value: '2' }])
  })

  it('validates the names list (400 empty/invalid, 413 over the item cap)', async () => {
    for (const names of [undefined, [], 'anthropic', ['anthropic', 'not a name']]) {
      bodyToReturn = { names }
      await expect(deleteSecrets(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    bodyToReturn = { names: Array.from({ length: FIELD_CAPS.vaultNames + 1 }, (_, i) => `connection:c${i}`) }
    await expect(deleteSecrets(fakeEvent())).rejects.toMatchObject({ statusCode: 413 })
  })

  it('requires auth (401) and the vault key (503)', async () => {
    authState.user = null
    bodyToReturn = { names: ['anthropic'] }
    await expect(deleteSecrets(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })

    authState.user = { sub: 'user-1' }
    process.env.NUXT_SECRETS_KEY = ''
    await expect(deleteSecrets(fakeEvent())).rejects.toMatchObject({ statusCode: 503 })
  })
})

// The route that makes an environment mismatch a ten-second check instead of an
// afternoon: hit it on each deployment, compare one field.
describe('GET /api/vault/health', () => {
  it('reports a healthy vault: every row readable, no mismatch', async () => {
    const { keyFingerprint } = await import('~~/server/utils/secretBox')
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-1' }
    await setSecret(fakeEvent())
    bodyToReturn = { name: 'connection:oanda-1', value: JSON.stringify({ apiKey: 'tok' }) }
    await setSecret(fakeEvent())

    const res = (await vaultHealth(fakeEvent())) as Record<string, unknown>
    expect(res.configured).toBe(true)
    expect(res.keyFingerprint).toBe(await keyFingerprint())
    expect(res.rows).toBe(2)
    expect(res.readable).toBe(2)
    expect(res.undecryptable).toBe(0)
    expect(res.undecryptableFingerprints).toEqual([])
  })

  it('names the foreign key when rows were sealed elsewhere', async () => {
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-1' }
    await setSecret(fakeEvent())
    db.rows.set('user-1:connection:elsewhere', {
      user_id: 'user-1',
      name: 'connection:elsewhere',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      iv: 'AAAAAAAAAAAAAAAA',
      key_version: 1,
      key_fingerprint: 'deadbeef',
      updated_at: new Date().toISOString()
    })

    const res = (await vaultHealth(fakeEvent())) as Record<string, unknown>
    expect(res.rows).toBe(2)
    expect(res.readable).toBe(1)
    expect(res.undecryptable).toBe(1)
    expect(res.undecryptableNames).toEqual(['connection:elsewhere'])
    expect(res.undecryptableFingerprints).toEqual(['deadbeef'])
    expect(res.keyFingerprint).not.toBe('deadbeef')
  })

  // Deliberately NOT a 503 like its siblings: "no key configured here" is one of
  // the answers this route exists to give, and failing closed would hide it.
  it('answers configured:false instead of 503 when no key is set', async () => {
    process.env.NUXT_SECRETS_KEY = ''
    const res = (await vaultHealth(fakeEvent())) as Record<string, unknown>
    expect(res.configured).toBe(false)
    expect(res.keyFingerprint).toBe('')
    expect(res.undecryptable).toBe(0)
  })

  it('still requires a session', async () => {
    authState.user = null
    await expect(vaultHealth(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('only counts the caller\'s rows', async () => {
    db.rows.set('user-2:anthropic', {
      user_id: 'user-2',
      name: 'anthropic',
      ciphertext: 'x',
      iv: 'y',
      key_version: 1,
      key_fingerprint: 'deadbeef',
      updated_at: new Date().toISOString()
    })
    const res = (await vaultHealth(fakeEvent())) as Record<string, unknown>
    expect(res.rows).toBe(0)
    expect(res.undecryptable).toBe(0)
  })
})

// The migration that adds key_fingerprint is applied by hand, so deployed code can
// meet a database without the column. A diagnostic that isn't there yet must never
// cost the user their credentials — storing and reading secrets has to keep working
// either way, or the fix becomes a worse outage than the bug.
describe('a database without the key_fingerprint column', () => {
  beforeEach(() => {
    db.noFingerprintColumn = true
  })

  it('still stores the secret, dropping only the diagnostic field', async () => {
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-1' }
    expect(await setSecret(fakeEvent())).toEqual({ ok: true })

    const row = db.rows.get('user-1:anthropic') as Record<string, unknown>
    expect(row).toBeDefined()
    expect(row).not.toHaveProperty('key_fingerprint')
    expect(row.ciphertext).toBeTruthy()
  })

  it('still lists and decrypts every secret', async () => {
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-1' }
    await setSecret(fakeEvent())

    const res = (await listSecrets(fakeEvent())) as {
      secrets: { name: string; value: string }[]
      undecryptableFingerprints: string[]
    }
    expect(res.secrets).toEqual([{ name: 'anthropic', value: 'sk-ant-1' }])
    expect(res.undecryptableFingerprints).toEqual([])
  })

  it('still answers health, reporting the row as readable', async () => {
    bodyToReturn = { name: 'anthropic', value: 'sk-ant-1' }
    await setSecret(fakeEvent())

    const res = (await vaultHealth(fakeEvent())) as Record<string, unknown>
    expect(res.configured).toBe(true)
    expect(res.rows).toBe(1)
    expect(res.readable).toBe(1)
  })

  it('reports an unreadable row as "unknown" rather than failing the whole read', async () => {
    db.rows.set('user-1:connection:stale', {
      user_id: 'user-1',
      name: 'connection:stale',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      iv: 'AAAAAAAAAAAAAAAA',
      key_version: 1,
      updated_at: new Date().toISOString()
    })
    const res = (await listSecrets(fakeEvent())) as {
      undecryptable: string[]
      undecryptableFingerprints: string[]
    }
    expect(res.undecryptable).toEqual(['connection:stale'])
    expect(res.undecryptableFingerprints).toEqual(['unknown'])
  })
})

describe('vault routes from the mobile app (Bearer, no cookie)', () => {
  beforeEach(() => {
    authState.user = null
    bearer.tokens = { 'phone-token': 'phone-user' }
  })

  it('stores a secret the phone typed under the token owner', async () => {
    bodyToReturn = { name: 'connection:from-phone', value: '{"apiKey":"k"}' }
    await expect(setSecret(bearerEvent('phone-token'))).resolves.toEqual({ ok: true })
    expect(db.rows.get('phone-user:connection:from-phone')).toBeDefined()
    // …and the web tab of the same account lists it, decrypted.
    authState.user = { sub: 'phone-user' }
    const listed = (await listSecrets(fakeEvent())) as { secrets: { name: string; value: string }[] }
    expect(listed.secrets).toEqual([{ name: 'connection:from-phone', value: '{"apiKey":"k"}' }])
  })

  it('deletes a secret the phone disconnected', async () => {
    db.rows.set('phone-user:connection:gone', {
      user_id: 'phone-user', name: 'connection:gone', ciphertext: 'x', iv: 'y', key_version: 1, updated_at: ''
    })
    bodyToReturn = { names: ['connection:gone'] }
    await expect(deleteSecrets(bearerEvent('phone-token'))).resolves.toEqual({ ok: true })
    expect(db.rows.has('phone-user:connection:gone')).toBe(false)
  })

  it('refuses a bad token instead of falling back to the cookie', async () => {
    authState.user = { sub: 'web-user' }
    bodyToReturn = { name: 'anthropic', value: 'sk' }
    await expect(setSecret(bearerEvent('forged'))).rejects.toMatchObject({ statusCode: 401 })
    expect(db.rows.size).toBe(0)
  })

  it('keeps the listing cookie-only: a phone never pulls every secret down', async () => {
    // The mobile app's contract (nexow-mobile connections_repository.dart):
    // it writes keys and never reads them back. The listing stays the web's.
    await expect(listSecrets(bearerEvent('phone-token'))).rejects.toMatchObject({ statusCode: 401 })
  })
})
