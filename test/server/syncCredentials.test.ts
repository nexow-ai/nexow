// @vitest-environment node
//
// The sealed half of cloud sync — `server/api/sync/credentials/{seal,open}.post.ts`.
//
// These two routes are the only path by which a user's raw connection credentials and
// BYOK secrets leave the device for the cloud. Everything else in a snapshot is
// ordinary data; this is the part that, mishandled, hands one account's live exchange
// keys to another. So the harness runs the REAL secretBox crypto (NUXT_SECRETS_KEY is
// set before the lazy key derivation reads it) against an in-memory stand-in for the
// `sync_credentials` table — a seal that "worked" against a stubbed cipher would prove
// nothing about the round trip.
//
// What these protect:
//
//   * seal → open returns the EXACT payload, through genuine AES-GCM;
//   * what lands in the table is ciphertext — the plaintext appears nowhere in the row;
//   * open is scoped by user_id. The service role bypasses RLS, so that filter IS the
//     authorization: another account presenting a valid ref must get 404, not a payload;
//   * both fail CLOSED when the vault key is absent (503), rather than degrading to
//     storing plaintext;
//   * a row that cannot be decrypted (rotated key, corrupt ciphertext) is 422, which the
//     client treats as "credentials unavailable" instead of aborting the whole pull;
//   * seal is insert-only: a changed credential mints a new row rather than overwriting,
//     because the client prunes superseded rows only after its push commits.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

interface CredRow {
  id: string
  user_id: string
  ciphertext: string
  iv: string
}

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))
const db = vi.hoisted(() => ({
  rows: [] as CredRow[],
  seq: 0,
  /** Make the INSERT answer with a PostgREST error, as a full table would. */
  insertError: false,
  /** Make the SELECT answer with a PostgREST error. */
  selectError: false
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      if (table !== 'sync_credentials') throw new Error(`unexpected table ${table}`)
      return {
        insert: (row: Omit<CredRow, 'id'>) => ({
          select: () => ({
            single: async () => {
              if (db.insertError) return { data: null, error: { message: 'insert failed' } }
              const saved = { id: `ref-${++db.seq}`, ...row }
              db.rows.push(saved)
              return { data: { id: saved.id }, error: null }
            }
          })
        }),
        select: () => {
          const filters: Record<string, unknown> = {}
          const builder = {
            eq(col: string, value: unknown) {
              filters[col] = value
              return builder
            },
            async maybeSingle() {
              if (db.selectError) return { data: null, error: { message: 'read failed' } }
              const hit = db.rows.find((r) =>
                Object.entries(filters).every(([col, v]) => (r as unknown as Record<string, unknown>)[col] === v)
              )
              return { data: hit ? { ciphertext: hit.ciphertext, iv: hit.iv } : null, error: null }
            }
          }
          return builder
        }
      }
    }
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  process.env.NUXT_SECRETS_KEY = 'sync-credentials-test-material'
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<any>
let seal: Handler
let open: Handler

beforeAll(async () => {
  seal = (await import('~~/server/api/sync/credentials/seal.post')).default as unknown as Handler
  open = (await import('~~/server/api/sync/credentials/open.post')).default as unknown as Handler
})

/** No cloudflare env on the event, so secretMaterial falls through to process.env. */
const event = () => ({ context: {} }) as unknown

beforeEach(() => {
  db.rows = []
  db.seq = 0
  db.insertError = false
  db.selectError = false
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined
})

/** A realistic payload: exactly the shape the sync client seals. */
const PAYLOAD = {
  connections: [{ id: 'c1', venueId: 'binance', credentials: { apiKey: 'AK-LIVE-KEY', secret: 'S-LIVE-SECRET' } }],
  secrets: [{ name: 'anthropic', value: 'sk-ant-LIVE' }]
}

describe('POST /api/sync/credentials/seal', () => {
  it('stores ciphertext and returns an opaque ref — the plaintext is nowhere in the row', async () => {
    bodyToReturn = { payload: PAYLOAD }
    const res = await seal(event())

    expect(res.ref).toBe('ref-1')
    expect(db.rows).toHaveLength(1)

    // The whole point of the route: nothing recognisable survives into the table.
    const stored = JSON.stringify(db.rows[0])
    expect(stored).not.toContain('AK-LIVE-KEY')
    expect(stored).not.toContain('S-LIVE-SECRET')
    expect(stored).not.toContain('sk-ant-LIVE')
    expect(stored).not.toContain('binance')
    expect(db.rows[0]!.ciphertext.length).toBeGreaterThan(0)
    expect(db.rows[0]!.iv.length).toBeGreaterThan(0)
  })

  it('scopes the row to the caller', async () => {
    authState.user = { sub: 'user-7' }
    bodyToReturn = { payload: PAYLOAD }
    await seal(event())
    expect(db.rows[0]!.user_id).toBe('user-7')
  })

  it('is insert-only: sealing again mints a NEW row rather than overwriting', async () => {
    bodyToReturn = { payload: PAYLOAD }
    const first = await seal(event())
    bodyToReturn = { payload: { ...PAYLOAD, secrets: [] } }
    const second = await seal(event())

    expect(second.ref).not.toBe(first.ref)
    expect(db.rows).toHaveLength(2)
  })

  it('refuses a signed-out caller before touching the vault', async () => {
    authState.user = null
    bodyToReturn = { payload: PAYLOAD }
    await expect(seal(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.rows).toHaveLength(0)
  })

  it('rejects a missing or non-object payload rather than sealing junk', async () => {
    for (const payload of [undefined, null, 'a string', 42]) {
      bodyToReturn = { payload }
      await expect(seal(event()), String(payload)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(db.rows).toHaveLength(0)
  })

  it('fails closed with 503 when the deployment has no vault key', async () => {
    const saved = process.env.NUXT_SECRETS_KEY
    delete process.env.NUXT_SECRETS_KEY
    try {
      bodyToReturn = { payload: PAYLOAD }
      await expect(seal(event())).rejects.toMatchObject({ statusCode: 503 })
      // Fails CLOSED — nothing was written in the clear as a fallback.
      expect(db.rows).toHaveLength(0)
    } finally {
      process.env.NUXT_SECRETS_KEY = saved
    }
  })

  it('surfaces a storage failure as 500 instead of a ref that opens nothing', async () => {
    db.insertError = true
    bodyToReturn = { payload: PAYLOAD }
    await expect(seal(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('POST /api/sync/credentials/open', () => {
  /** Seal PAYLOAD as `user` and hand back the ref. */
  async function sealAs(user: string): Promise<string> {
    const before = authState.user
    authState.user = { sub: user }
    bodyToReturn = { payload: PAYLOAD }
    const { ref } = await seal(event())
    authState.user = before
    return ref
  }

  it('round-trips the exact payload through real AES-GCM', async () => {
    const ref = await sealAs('user-1')
    bodyToReturn = { ref }
    const res = await open(event())
    expect(res.payload).toEqual(PAYLOAD)
  })

  it('will not open another account\'s ref, even though the ref is valid', async () => {
    const ref = await sealAs('user-1')

    // A second account presents a ref it does not own. The service role bypasses
    // RLS, so the handler's user_id filter is the only thing standing here.
    authState.user = { sub: 'attacker' }
    bodyToReturn = { ref }
    await expect(open(event())).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses a signed-out caller', async () => {
    const ref = await sealAs('user-1')
    authState.user = null
    bodyToReturn = { ref }
    await expect(open(event())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('rejects a missing or blank ref before querying', async () => {
    for (const ref of [undefined, '', '   ']) {
      bodyToReturn = { ref }
      await expect(open(event()), JSON.stringify(ref)).rejects.toMatchObject({ statusCode: 400 })
    }
  })

  it('answers 404 for a ref that does not exist', async () => {
    bodyToReturn = { ref: 'ref-nope' }
    await expect(open(event())).rejects.toMatchObject({ statusCode: 404 })
  })

  it('fails closed with 503 when the deployment has no vault key', async () => {
    const ref = await sealAs('user-1')
    const saved = process.env.NUXT_SECRETS_KEY
    delete process.env.NUXT_SECRETS_KEY
    try {
      bodyToReturn = { ref }
      await expect(open(event())).rejects.toMatchObject({ statusCode: 503 })
    } finally {
      process.env.NUXT_SECRETS_KEY = saved
    }
  })

  it('answers 422 — not 500, and not a partial payload — when the row cannot be decrypted', async () => {
    await sealAs('user-1')
    // What a rotated key or a corrupt row looks like: the GCM auth tag fails.
    db.rows[0]!.ciphertext = Buffer.from('not the ciphertext you are looking for').toString('base64')
    bodyToReturn = { ref: 'ref-1' }
    await expect(open(event())).rejects.toMatchObject({ statusCode: 422 })
  })

  it('surfaces a read failure as 500 rather than a silent empty restore', async () => {
    const ref = await sealAs('user-1')
    db.selectError = true
    bodyToReturn = { ref }
    await expect(open(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
