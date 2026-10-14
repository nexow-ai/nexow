// @vitest-environment node
//
// The /api/devices/* handlers, end to end against an in-memory stand-in for
// PostgREST (same harness shape as test/server/vault.test.ts: Nitro auto-imports
// on globalThis, `#supabase/server` mocked for auth, serviceRoleClient replaced).
//
// What these cover is the behaviour that makes the feature trustworthy rather than
// decorative:
//
//   * a blocked address is refused, retroactively revoked, and recorded;
//   * revoke/remove/unblock are scoped by user_id — the service role bypasses RLS,
//     so the handler's own filter IS the authorization;
//   * privacy-mode accounts get session tracking WITHOUT a location trail;
//   * login history opens an entry per new session, not per page load.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, getRequestHeader, getRequestIP } from 'h3'
import { guardScope, MAX_BODY_BYTES, RATE_RULES } from '~~/server/utils/requestGuards'

// ---- in-memory database -------------------------------------------------------

type Row = Record<string, any>

// Concrete keys, NOT `Record<string, Row[]>`: the assertions below read
// `db.tables.user_devices` directly, and an index signature would make every one of
// those reads `Row[] | undefined` under noUncheckedIndexedAccess. The query builder
// looks tables up by a dynamic name, so it widens at its own three call sites.
const db = vi.hoisted(() => ({
  tables: {
    profiles: [] as Row[],
    user_devices: [] as Row[],
    user_device_logins: [] as Row[],
    user_ip_blocks: [] as Row[]
  },
  seq: 0,
  /** A table whose SELECTs answer `{ error }` — a database that cannot be read. */
  failReads: null as string | null
}))

/** The tables, keyed by the dynamic name a query carries. */
const tablesByName = () => db.tables as unknown as Record<string, Row[]>

const authState = vi.hoisted(() => ({
  user: { sub: 'user-1', session_id: 'sess-a' } as Record<string, unknown> | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { kind: 'eq' | 'neq' | 'is' | 'in'; col: string; value: unknown }

  /** A thenable query builder covering the subset of PostgREST the handlers use. */
  class Query {
    private filters: Filter[] = []
    private selected = false
    private one: 'single' | 'maybe' | null = null
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null

    constructor(
      private table: string,
      private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete',
      private payload?: Row | Row[],
      private conflict?: string[]
    ) {}

    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    neq(col: string, value: unknown) { this.filters.push({ kind: 'neq', col, value }); return this }
    is(col: string, value: unknown) { this.filters.push({ kind: 'is', col, value }); return this }
    in(col: string, value: unknown[]) { this.filters.push({ kind: 'in', col, value }); return this }
    select() { this.selected = true; return this }
    single() { this.one = 'single'; this.selected = true; return this }
    maybeSingle() { this.one = 'maybe'; this.selected = true; return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) {
      this.sortBy = { col, asc: opts?.ascending !== false }
      return this
    }

    private rows(): Row[] {
      const tables = tablesByName()
      return tables[this.table] ?? (tables[this.table] = [])
    }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        if (f.kind === 'eq') return row[f.col] === f.value
        if (f.kind === 'neq') return row[f.col] !== f.value
        if (f.kind === 'is') return (row[f.col] ?? null) === f.value
        return Array.isArray(f.value) && f.value.includes(row[f.col])
      })
    }

    private shape(list: Row[]) {
      let out = [...list]
      if (this.sortBy) {
        const { col, asc } = this.sortBy
        out.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
      }
      if (this.limitN != null) out = out.slice(0, this.limitN)
      if (this.one === 'single') {
        return out.length === 1
          ? { data: out[0], error: null }
          : { data: null, error: { message: 'expected exactly one row' } }
      }
      if (this.one === 'maybe') return { data: out[0] ?? null, error: null }
      return { data: out, error: null }
    }

    private run() {
      const rows = this.rows()
      switch (this.op) {
        case 'select':
          if (db.failReads === this.table) return { data: null, error: { message: 'relation unavailable' } }
          return this.shape(rows.filter((r) => this.matches(r)))
        case 'insert': {
          const incoming = Array.isArray(this.payload) ? this.payload : [this.payload as Row]
          const added = incoming.map((r) => ({ id: `row-${++db.seq}`, created_at: NOW, updated_at: NOW, ...r }))
          rows.push(...added)
          return this.selected ? this.shape(added) : { data: null, error: null }
        }
        case 'upsert': {
          const row = this.payload as Row
          const keys = this.conflict ?? []
          const found = rows.find((r) => keys.every((k) => r[k] === row[k]))
          if (found) {
            Object.assign(found, row, { updated_at: NOW })
            return this.selected ? this.shape([found]) : { data: null, error: null }
          }
          const added = { id: `row-${++db.seq}`, created_at: NOW, updated_at: NOW, ...row }
          rows.push(added)
          return this.selected ? this.shape([added]) : { data: null, error: null }
        }
        case 'update': {
          const hit = rows.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload, { updated_at: NOW })
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
        case 'delete': {
          const hit = rows.filter((r) => this.matches(r))
          tablesByName()[this.table] = rows.filter((r) => !hit.includes(r))
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
      }
    }

    // Awaiting the builder is what executes it, exactly like PostgREST.
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(this.run()).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    }
  }

  const NOW = '2026-07-29T10:00:00.000Z'

  return {
    serviceRoleClient: () => ({
      from: (table: string) => ({
        select: () => new Query(table, 'select').select(),
        insert: (payload: Row | Row[]) => new Query(table, 'insert', payload),
        update: (payload: Row) => new Query(table, 'update', payload),
        upsert: (payload: Row, opts?: { onConflict?: string }) =>
          new Query(table, 'upsert', payload, opts?.onConflict?.split(',')),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.getRequestIP = getRequestIP
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<any>
let heartbeat: Handler
let listDevices: Handler
let revoke: Handler
let remove: Handler
let block: Handler
let unblock: Handler

beforeAll(async () => {
  heartbeat = (await import('~~/server/api/devices/heartbeat.post')).default as unknown as Handler
  listDevices = (await import('~~/server/api/devices/index.get')).default as unknown as Handler
  revoke = (await import('~~/server/api/devices/revoke.post')).default as unknown as Handler
  remove = (await import('~~/server/api/devices/remove.post')).default as unknown as Handler
  block = (await import('~~/server/api/devices/block.post')).default as unknown as Handler
  unblock = (await import('~~/server/api/devices/unblock.post')).default as unknown as Handler
})

const KEY_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const KEY_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'

/** An event carrying a client IP the way Cloudflare delivers one. */
function eventFrom(ip: string, cf?: Record<string, unknown>) {
  return {
    node: { req: { headers: { 'cf-connecting-ip': ip }, socket: { remoteAddress: ip } } },
    context: cf ? { cloudflare: { request: { cf } } } : {}
  } as unknown
}

async function checkIn(ip: string, body: Record<string, unknown>, cf?: Record<string, unknown>) {
  bodyToReturn = body
  return heartbeat(eventFrom(ip, cf))
}

beforeEach(() => {
  for (const key of Object.keys(db.tables)) tablesByName()[key] = []
  db.seq = 0
  db.failReads = null
  db.tables.profiles.push({ id: 'user-1', storage_mode: 'cloud' })
  authState.user = { sub: 'user-1', session_id: 'sess-a' }
  bodyToReturn = undefined
  delete process.env.NEXOW_GEOIP_URL
})

// ---------------------------------------------------------------------------

describe('guard scope', () => {
  it('routes /api/devices/ through its own rate + body budget', () => {
    expect(guardScope('/api/devices/heartbeat')).toBe('device')
    expect(guardScope('/api/devices/block?x=1')).toBe('device')
    expect(RATE_RULES.device.limit).toBeGreaterThan(0)
    expect(MAX_BODY_BYTES.device).toBe(8 * 1024)
  })
})

describe('POST /api/devices/heartbeat', () => {
  // The heartbeat is the path that actually ends a session, so a deny list it cannot read must
  // stop it, not wave the request through as if the list were empty. Its reads run together
  // now, which is exactly why this is pinned: a failed read must still abort BEFORE any write.
  it('fails closed when the deny list cannot be read, and writes nothing', async () => {
    db.failReads = 'user_ip_blocks'

    await expect(checkIn('203.0.113.9', { deviceKey: KEY_A, platform: 'macos' })).rejects.toMatchObject({
      statusCode: 500
    })

    expect(db.tables.user_devices).toHaveLength(0)
    expect(db.tables.user_device_logins).toHaveLength(0)
  })

  it('registers a device with the server-derived address and location', async () => {
    const res = await checkIn(
      '203.0.113.9',
      { deviceKey: KEY_A, platform: 'macos', deviceType: 'desktop', browser: 'Safari', browserVersion: '18.2' },
      { city: 'Barcelona', country: 'ES', latitude: '41.38', longitude: '2.17' }
    )

    expect(res.revoked).toBe(false)
    expect(res.ip).toBe('203.0.113.9')

    const row = db.tables.user_devices[0]!
    expect(row).toMatchObject({
      user_id: 'user-1',
      device_key: KEY_A,
      platform: 'macos',
      browser: 'Safari',
      last_ip: '203.0.113.9',
      last_city: 'Barcelona',
      last_country_code: 'ES',
      login_count: 1
    })
  })

  it('refuses client-supplied identity fields it does not own', async () => {
    // The client sends labels. Anything that claims to be a fact is derived here.
    await checkIn('203.0.113.9', {
      deviceKey: KEY_A,
      platform: 'not-a-platform',
      deviceType: 'hovercraft',
      last_ip: '10.0.0.1',
      browser: 'X'.repeat(500)
    })
    const row = db.tables.user_devices[0]!
    expect(row.platform).toBe('unknown')
    expect(row.device_type).toBe('unknown')
    expect(row.last_ip).toBe('203.0.113.9')
    expect(row.browser.length).toBeLessThanOrEqual(40)
  })

  it('rejects a malformed device key', async () => {
    await expect(checkIn('203.0.113.9', { deviceKey: 'nope' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(checkIn('203.0.113.9', {})).rejects.toMatchObject({ statusCode: 400 })
  })

  it('opens one login entry per session, not per page load', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    expect(db.tables.user_device_logins).toHaveLength(1)
    expect(db.tables.user_devices[0]!.login_count).toBe(1)

    // A genuinely new sign-in mints a new session id.
    authState.user = { sub: 'user-1', session_id: 'sess-b' }
    await checkIn('198.51.100.7', { deviceKey: KEY_A })
    expect(db.tables.user_device_logins).toHaveLength(2)
    expect(db.tables.user_devices[0]!.login_count).toBe(2)
    expect(db.tables.user_devices[0]!.last_ip).toBe('198.51.100.7')
  })

  it('reports a revocation to a device that was offline when it happened', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    db.tables.user_devices[0]!.revoked_at = '2026-07-29T09:00:00.000Z'
    db.tables.user_devices[0]!.revoked_reason = 'user'

    // Same session — still revoked, and the client signs itself out on this answer.
    const res = await checkIn('203.0.113.9', { deviceKey: KEY_A })
    expect(res.revoked).toBe(true)
  })

  it('lets a genuine re-sign-in clear the revocation', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    db.tables.user_devices[0]!.revoked_at = '2026-07-29T09:00:00.000Z'
    db.tables.user_devices[0]!.revoked_reason = 'user'

    authState.user = { sub: 'user-1', session_id: 'sess-fresh' }
    const res = await checkIn('203.0.113.9', { deviceKey: KEY_A })
    expect(res.revoked).toBe(false)
    expect(db.tables.user_devices[0]!.revoked_at).toBeNull()
  })

  it('refuses a blocked address, revokes the device and records the attempt', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    db.tables.user_ip_blocks.push({ id: 'b1', user_id: 'user-1', ip: '203.0.113.0/24', created_at: '2026-07-29' })

    await expect(checkIn('203.0.113.9', { deviceKey: KEY_A })).rejects.toMatchObject({
      statusCode: 403,
      data: { blocked: true, rule: '203.0.113.0/24' }
    })

    expect(db.tables.user_devices[0]!.revoked_reason).toBe('ip_blocked')
    expect(db.tables.user_device_logins.some((l) => l.kind === 'blocked')).toBe(true)
  })

  it('does not let a blocked device refresh its own last_seen_at', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    const seenBefore = db.tables.user_devices[0]!.last_seen_at
    db.tables.user_ip_blocks.push({ id: 'b1', user_id: 'user-1', ip: '203.0.113.9', created_at: '2026-07-29' })

    await expect(checkIn('203.0.113.9', { deviceKey: KEY_A })).rejects.toMatchObject({ statusCode: 403 })
    // A refused device must not look "active" in the panel that blocked it.
    expect(db.tables.user_devices[0]!.last_seen_at).toBe(seenBefore)
  })

  it('tracks the session but not the location for a privacy-mode account', async () => {
    db.tables.profiles[0]!.storage_mode = 'local'
    const res = await checkIn('203.0.113.9', { deviceKey: KEY_A }, { city: 'Barcelona', country: 'ES' })

    const row = db.tables.user_devices[0]!
    expect(row.device_key).toBe(KEY_A) // the session IS tracked
    expect(row.last_ip).toBeNull() // the trail is not
    expect(row.last_city).toBeNull()
    expect(row.last_country_code).toBeNull()
    expect(res.ip).toBeNull()
    expect(db.tables.user_device_logins[0]!.ip).toBeNull()
  })

  it('still enforces the deny list in privacy mode', async () => {
    // Matching an address in memory never required storing it.
    db.tables.profiles[0]!.storage_mode = 'local'
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    db.tables.user_ip_blocks.push({ id: 'b1', user_id: 'user-1', ip: '203.0.113.9', created_at: '2026-07-29' })

    await expect(checkIn('203.0.113.9', { deviceKey: KEY_A })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('requires a session', async () => {
    authState.user = null
    await expect(checkIn('203.0.113.9', { deviceKey: KEY_A })).rejects.toMatchObject({ statusCode: 401 })
  })
})

describe('POST /api/devices/revoke', () => {
  beforeEach(async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    authState.user = { sub: 'user-1', session_id: 'sess-b' }
    await checkIn('198.51.100.7', { deviceKey: KEY_B })
    authState.user = { sub: 'user-1', session_id: 'sess-a' }
  })

  it('ends one device and leaves the rest alone', async () => {
    const target = db.tables.user_devices.find((d) => d.device_key === KEY_B)!
    bodyToReturn = { deviceId: target.id }
    await expect(revoke(eventFrom('203.0.113.9'))).resolves.toEqual({ revoked: 1 })

    expect(target.revoked_at).toBeTruthy()
    expect(target.revoked_reason).toBe('user')
    expect(db.tables.user_devices.find((d) => d.device_key === KEY_A)!.revoked_at).toBeUndefined()
  })

  it('refuses to touch another account\'s device', async () => {
    // The service role bypasses RLS, so the user_id filter is the authorization.
    db.tables.user_devices.push({ id: 'other-1', user_id: 'user-2', device_key: 'zzz', revoked_at: null })
    bodyToReturn = { deviceId: 'other-1' }
    await expect(revoke(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 404 })
    expect(db.tables.user_devices.find((d) => d.id === 'other-1')!.revoked_at).toBeNull()
  })

  it('signs out everywhere else, keeping the caller', async () => {
    bodyToReturn = { all: true, keepDeviceKey: KEY_A }
    const res = await revoke(eventFrom('203.0.113.9'))
    expect(res.revoked).toBe(1)

    expect(db.tables.user_devices.find((d) => d.device_key === KEY_A)!.revoked_at).toBeUndefined()
    expect(db.tables.user_devices.find((d) => d.device_key === KEY_B)!.revoked_reason).toBe('others')
  })

  it('is idempotent for a device that is already signed out', async () => {
    const target = db.tables.user_devices.find((d) => d.device_key === KEY_B)!
    bodyToReturn = { deviceId: target.id }
    await revoke(eventFrom('203.0.113.9'))
    const firstStamp = target.revoked_at
    await expect(revoke(eventFrom('203.0.113.9'))).resolves.toMatchObject({ alreadyRevoked: true })
    expect(target.revoked_at).toBe(firstStamp)
  })
})

describe('POST /api/devices/remove', () => {
  beforeEach(async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    authState.user = { sub: 'user-1', session_id: 'sess-b' }
    await checkIn('198.51.100.7', { deviceKey: KEY_B })
    authState.user = { sub: 'user-1', session_id: 'sess-a' }
  })

  it('refuses to remove a device that is still signed in', async () => {
    // Deleting the row would delete the revocation flag with it, and the device
    // would re-register itself looking brand new.
    const target = db.tables.user_devices.find((d) => d.device_key === KEY_B)!
    bodyToReturn = { deviceId: target.id, callerDeviceKey: KEY_A }
    await expect(remove(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('refuses to remove the device making the request', async () => {
    const target = db.tables.user_devices.find((d) => d.device_key === KEY_A)!
    bodyToReturn = { deviceId: target.id, callerDeviceKey: KEY_A }
    await expect(remove(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('drops a revoked device and its history', async () => {
    const target = db.tables.user_devices.find((d) => d.device_key === KEY_B)!
    target.revoked_at = '2026-07-29T09:30:00.000Z'
    bodyToReturn = { deviceId: target.id, callerDeviceKey: KEY_A }
    await expect(remove(eventFrom('203.0.113.9'))).resolves.toEqual({ removed: 1 })
    expect(db.tables.user_devices.some((d) => d.device_key === KEY_B)).toBe(false)
  })
})

describe('POST /api/devices/block + unblock', () => {
  beforeEach(async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    authState.user = { sub: 'user-1', session_id: 'sess-b' }
    await checkIn('198.51.100.7', { deviceKey: KEY_B })
    authState.user = { sub: 'user-1', session_id: 'sess-a' }
  })

  it('stores the rule in canonical form', async () => {
    bodyToReturn = { ip: '198.51.100.42/24', note: 'café wifi', callerDeviceKey: KEY_A }
    const res = await block(eventFrom('203.0.113.9'))
    expect(res.block.ip).toBe('198.51.100.0/24')
    expect(res.block.note).toBe('café wifi')
  })

  it('is retroactive — it ends the sessions already on that address', async () => {
    bodyToReturn = { ip: '198.51.100.7', callerDeviceKey: KEY_A }
    const res = await block(eventFrom('203.0.113.9'))
    expect(res.revoked).toBe(1)
    expect(db.tables.user_devices.find((d) => d.device_key === KEY_B)!.revoked_reason).toBe('ip_blocked')
  })

  it('refuses a rule that would lock the caller out', async () => {
    // One click, no way back in from that network — not a decision to honour silently.
    bodyToReturn = { ip: '203.0.113.0/24', callerDeviceKey: KEY_A }
    await expect(block(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 400 })
    expect(db.tables.user_ip_blocks).toHaveLength(0)
  })

  it('rejects input that is not an address or range', async () => {
    bodyToReturn = { ip: 'everyone', callerDeviceKey: KEY_A }
    await expect(block(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('removes a block, without resurrecting the sessions it ended', async () => {
    bodyToReturn = { ip: '198.51.100.7', callerDeviceKey: KEY_A }
    const added = await block(eventFrom('203.0.113.9'))

    bodyToReturn = { id: added.block.id }
    await expect(unblock(eventFrom('203.0.113.9'))).resolves.toEqual({ removed: 1 })
    expect(db.tables.user_ip_blocks).toHaveLength(0)
    expect(db.tables.user_devices.find((d) => d.device_key === KEY_B)!.revoked_at).toBeTruthy()
  })

  it('refuses to unblock another account\'s row', async () => {
    db.tables.user_ip_blocks.push({ id: 'b-other', user_id: 'user-2', ip: '192.0.2.1', created_at: '2026-07-29' })
    bodyToReturn = { id: 'b-other' }
    await expect(unblock(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 404 })
    expect(db.tables.user_ip_blocks).toHaveLength(1)
  })
})

describe('GET /api/devices', () => {
  it('returns the devices, the history and the deny list in the wire shape', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A, platform: 'linux', browser: 'Firefox' }, { country: 'ES' })
    db.tables.user_ip_blocks.push({ id: 'b1', user_id: 'user-1', ip: '192.0.2.0/24', note: null, created_at: '2026-07-29' })

    const res = await listDevices(eventFrom('203.0.113.9'))
    expect(res.devices).toHaveLength(1)
    expect(res.devices[0]).toMatchObject({
      deviceKey: KEY_A,
      platform: 'linux',
      browser: 'Firefox',
      ip: '203.0.113.9',
      countryCode: 'ES'
    })
    expect(res.logins).toHaveLength(1)
    expect(res.logins[0].kind).toBe('login')
    expect(res.blocks).toEqual([{ id: 'b1', ip: '192.0.2.0/24', note: null, createdAt: '2026-07-29' }])
  })

  it('never leaks another account\'s rows', async () => {
    await checkIn('203.0.113.9', { deviceKey: KEY_A })
    db.tables.user_devices.push({ id: 'x', user_id: 'user-2', device_key: 'zzz', last_seen_at: '2026-07-29' })
    const res = await listDevices(eventFrom('203.0.113.9'))
    expect(res.devices).toHaveLength(1)
    expect(res.devices[0].deviceKey).toBe(KEY_A)
  })

  it('requires a session', async () => {
    authState.user = null
    await expect(listDevices(eventFrom('203.0.113.9'))).rejects.toMatchObject({ statusCode: 401 })
  })
})
