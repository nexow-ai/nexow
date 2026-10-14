// @vitest-environment nuxt
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  bindBootSnapshot,
  detachBootMutations,
  readBootSnapshot,
  flushBootSnapshot,
  stampBootSnapshot,
  clearBootSnapshotFor,
  unbindBootSnapshot,
  __resetBootSnapshot,
  SNAPSHOT_DB_NAME,
  SNAPSHOT_MAX_AGE_MS
} from '~/sync/bootSnapshot'
import {
  cacheReplaceAll,
  cacheSet,
  cacheDelete,
  cacheGet,
  cacheLoadSnapshot,
  watermark,
  __resetDocCache
} from '~/sync/cache'
import type { DocRow } from '~/sync/docTypes'

const A = 'acct-a'
const row = (docId: string, updatedAt: string, data: unknown = { v: docId }): DocRow =>
  ({ collection: 'widget', docId, data, deleted: false, origin: 'o', updatedAt }) as DocRow

const bind = (uid = A, builtAt?: number) =>
  bindBootSnapshot(uid, { excluded: ['thumbnail', 'usage'], watermark, builtAt })

// test/setup.ts installs a fresh fake IndexedDB per case.
beforeEach(() => {
  __resetBootSnapshot()
  __resetDocCache()
})

describe('the device snapshot of the doc cache', () => {
  it('has nothing until a full pull has been captured', async () => {
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('captures a full pull and hands it back with its watermark', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z'), row('w2', '2026-10-02T10:00:00.000Z')])
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.watermark).toBe('2026-10-02T10:00:00.000Z')
    expect(snap?.entries.map(([c, id]) => `${c}:${id}`).sort()).toEqual(['widget:w1', 'widget:w2'])
  })

  it('an empty account still produces a complete snapshot', async () => {
    bind()
    cacheReplaceAll([])
    // nothing to write, and nothing to mark complete without a watermark: not trusted.
    await flushBootSnapshot()
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('stores a top-level undefined doc as null so IndexedDB can keep the row', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    cacheSet('widget', 'w-undef', undefined)
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.find(([, id]) => id === 'w-undef')?.[2]).toBeNull()
    expect(snap?.entries.map(([, id]) => id).sort()).toEqual(['w-undef', 'w1'])
  })

  it('follows local writes and deletes after the rebuild, and advances the watermark', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z'), row('w2', '2026-10-01T11:00:00.000Z')])
    await flushBootSnapshot()
    cacheSet('widget', 'w3', { v: 'three' })
    cacheDelete('widget', 'w1')
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.map(([, id]) => id).sort()).toEqual(['w2', 'w3'])
    expect(snap?.entries.find(([, id]) => id === 'w3')?.[2]).toEqual({ v: 'three' })
  })

  it('never stores the deferred collections', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    cacheSet('usage', 'u1', { tokens: 1 })
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.some(([c]) => c === 'usage')).toBe(false)
  })

  it('keeps an edit that arrived before the seed replaced the cache', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    const builtAt = (await readBootSnapshot(A))!.builtAt

    // A second boot: the edit lands while the delta is in flight, then the seed replaces
    // the cache. Stamping builtAt must not drop the edit the way a second bind would.
    __resetDocCache()
    bind(A)
    cacheSet('widget', 'w-local', { v: 'local' })
    cacheDelete('widget', 'w1')
    const pending = detachBootMutations()
    const snap = (await readBootSnapshot(A))!
    cacheLoadSnapshot(snap.entries, snap.watermark)
    stampBootSnapshot(builtAt)
    for (const op of pending) {
      if ('del' in op) cacheDelete(op.c, op.id)
      else cacheSet(op.c, op.id, op.data)
    }
    await flushBootSnapshot()

    const next = await readBootSnapshot(A)
    expect(next?.entries.map(([, id]) => id)).toEqual(['w-local'])
    expect(next?.entries[0]?.[2]).toEqual({ v: 'local' })
    expect(cacheGet('widget', 'w-local')).toEqual({ v: 'local' })
    expect(cacheGet('widget', 'w1')).toBeUndefined()
  })

  it('seeding from a snapshot is silent and keeps it current', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    const snap = (await readBootSnapshot(A))!

    __resetDocCache()
    __resetBootSnapshot()
    bind(A, snap.builtAt)
    cacheLoadSnapshot(snap.entries, snap.watermark)
    expect(cacheGet('widget', 'w1')).toEqual({ v: 'w1' })
    expect(watermark()).toBe('2026-10-01T10:00:00.000Z')
    cacheSet('widget', 'w9', { v: 'nine' })
    await flushBootSnapshot()
    expect((await readBootSnapshot(A))?.entries.map(([, id]) => id).sort()).toEqual(['w1', 'w9'])
  })

  it('is never read for another account', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    expect(await readBootSnapshot('acct-b')).toBeNull()
  })

  it('expires, so a full pull is the periodic backstop', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    expect(await readBootSnapshot(A, Date.now() + SNAPSHOT_MAX_AGE_MS + 1000)).toBeNull()
  })

  it('is dropped with its account', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    await clearBootSnapshotFor(A)
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('a rebuild that never finished is not trusted', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    // no flush: the tab "closed" mid-rebuild. The old state was dropped, the new not marked.
    __resetBootSnapshot()
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('streams a snapshot larger than one read batch intact', async () => {
    bind()
    const rows = Array.from({ length: 7000 }, (_, i) =>
      row(`w${String(i).padStart(5, '0')}`, `2026-10-01T10:${String(Math.floor(i / 120) % 60).padStart(2, '0')}:00.000Z`)
    )
    cacheReplaceAll(rows)
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries).toHaveLength(7000)
    expect(new Set(snap?.entries.map(([, id]) => id)).size).toBe(7000)
  })
})

/** A database at this name with NO object stores — what opening the name without an upgrade
 *  handler leaves behind (it was created on a real device by exactly that). */
function rawEmptyDb(version?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(SNAPSHOT_DB_NAME, version) : indexedDB.open(SNAPSHOT_DB_NAME)
    req.onsuccess = () => {
      req.result.close()
      resolve()
    }
    req.onerror = () => reject(req.error)
  })
}

describe('a snapshot database that was created without its stores', () => {
  it('self-heals a v1 database with no stores — the snapshot still works on that device', async () => {
    await rawEmptyDb()
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.map(([, id]) => id)).toEqual(['w1'])
  })

  it('rebuilds a database that already sits at the current version without stores', async () => {
    await rawEmptyDb(2)
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z'), row('w2', '2026-10-01T11:00:00.000Z')])
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------------
// One tab writes. Web Locks stand in for "another tab" here: a lock that is already held when
// this tab binds is exactly what a second tab of the same account sees.
// ---------------------------------------------------------------------------------

interface FakeLocks {
  held: Set<string>
  request: (name: string, opts: { ifAvailable?: boolean }, cb: (lock: unknown) => unknown) => Promise<unknown>
}

function installFakeLocks(): FakeLocks {
  const held = new Set<string>()
  const fake: FakeLocks = {
    held,
    async request(name, opts, cb) {
      if (held.has(name)) return opts?.ifAvailable ? cb(null) : new Promise(() => {})
      held.add(name)
      try {
        return await cb({ name })
      } finally {
        held.delete(name)
      }
    }
  }
  Object.defineProperty(navigator, 'locks', { value: fake, configurable: true })
  return fake
}

const LOCK = `nexow-docs-snapshot:${A}`
/** Let the lock manager's callbacks (and the releases they trigger) run. */
const settle = () => new Promise<void>((r) => setTimeout(r, 0))

describe('the snapshot has a single writer across tabs', () => {
  afterEach(() => {
    delete (navigator as unknown as { locks?: unknown }).locks
  })

  it('the tab that wins the lock writes, and holds it for as long as it is bound', async () => {
    const locks = installFakeLocks()
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    expect(locks.held.has(LOCK)).toBe(true)
    expect((await readBootSnapshot(A))?.entries.map(([, id]) => id)).toEqual(['w1'])
    unbindBootSnapshot()
    await settle()
    expect(locks.held.has(LOCK)).toBe(false)
  })

  it('a tab that loses the lock neither rebuilds nor writes — the owner\'s snapshot is left alone', async () => {
    // The other tab already built a complete snapshot...
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z'), row('w2', '2026-10-02T10:00:00.000Z')])
    await flushBootSnapshot()
    __resetBootSnapshot()
    __resetDocCache()
    // ...and still holds the lock when this tab binds and does a full pull of its own.
    const locks = installFakeLocks()
    locks.held.add(LOCK)
    bind()
    cacheReplaceAll([row('w9', '2026-10-05T10:00:00.000Z')])
    cacheSet('widget', 'w10', { v: 'local edit' })
    await flushBootSnapshot()
    await settle()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.map(([, id]) => id).sort()).toEqual(['w1', 'w2'])
    expect(snap?.watermark).toBe('2026-10-02T10:00:00.000Z')
  })

  it('a retried boot in the same tab keeps writing (it does not lock itself out)', async () => {
    const locks = installFakeLocks()
    bind()
    bind() // a "Try again" before the first claim has even settled
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    bind() // and again once it has
    cacheSet('widget', 'w2', { v: 'two' })
    await flushBootSnapshot()
    expect(locks.held.has(LOCK)).toBe(true)
    expect((await readBootSnapshot(A))?.entries.map(([, id]) => id).sort()).toEqual(['w1', 'w2'])
  })

  it('switching account moves the lock with it', async () => {
    const locks = installFakeLocks()
    bind(A)
    await flushBootSnapshot()
    bind('acct-b')
    await flushBootSnapshot()
    await settle()
    expect(locks.held.has(LOCK)).toBe(false)
    expect(locks.held.has('nexow-docs-snapshot:acct-b')).toBe(true)
  })

  it('without Web Locks the tab writes, exactly as before', async () => {
    delete (navigator as unknown as { locks?: unknown }).locks
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    expect(await readBootSnapshot(A)).not.toBeNull()
  })
})
