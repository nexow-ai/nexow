import { openDB, type IDBPDatabase } from 'idb'
import { validateJournalRecord, type JournalRecord, type JournalStorage } from './journal'

const DATABASE = 'nexow-widget-journal'
const STORE = 'widgets'
const MIGRATION_LEASE_MS = 120_000
interface OwnerMigration { kind: 'owner-migration'; ownerId: string; id: string; expiresAt: number; sealed: boolean }
let database: Promise<IDBPDatabase> | null = null
const key = (ownerId: string, widgetId: string) => JSON.stringify([ownerId, widgetId])
const migrationKey = (ownerId: string) => JSON.stringify(['owner-migration', ownerId, 1])
function db() {
  database ??= openDB(DATABASE, 1, { upgrade(next) { next.createObjectStore(STORE) } })
  return database
}
function checkedMigration(raw: unknown, ownerId: string): OwnerMigration | null {
  if (raw === undefined) return null
  const value = raw as OwnerMigration
  if (!value || value.kind !== 'owner-migration' || value.ownerId !== ownerId || typeof value.id !== 'string'
    || !value.id || !Number.isFinite(value.expiresAt) || typeof value.sealed !== 'boolean') throw new Error('The widget storage move status cannot be read safely.')
  return value
}
function assertMigration(raw: unknown, ownerId: string, permit?: string): OwnerMigration | null {
  const lease = checkedMigration(raw, ownerId)
  if (permit && (!lease || lease.expiresAt <= Date.now() || lease.id !== permit)) throw new Error('The widget storage move lease expired or changed. Please retry.')
  if (lease && lease.expiresAt > Date.now() && (!permit || lease.sealed)) throw new Error('Widget storage is moving. Your edit was not accepted; retry after the move finishes.')
  return lease
}
async function ownerRecords(store: { getAllKeys(): Promise<IDBValidKey[]>; getAll(): Promise<unknown[]> }, ownerId: string): Promise<JournalRecord[]> {
  const keys = await store.getAllKeys(), values = await store.getAll()
  const records: JournalRecord[] = []
  for (let index = 0; index < keys.length; index++) {
    if (typeof keys[index] !== 'string') continue
    let scope: unknown
    try { scope = JSON.parse(keys[index] as string) } catch { continue }
    if (!Array.isArray(scope) || scope.length !== 2 || scope[0] !== ownerId || typeof scope[1] !== 'string') continue
    records.push(validateJournalRecord(values[index], ownerId, scope[1]))
  }
  return records
}
function journalStorage(permit?: string): JournalStorage {
  return {
    async read(ownerId, widgetId) {
      const value: unknown = await (await db()).get(STORE, key(ownerId, widgetId))
      return value === undefined ? null : validateJournalRecord(value, ownerId, widgetId)
    },
    async compareAndSet(ownerId, widgetId, expectedSequence, next) {
      validateJournalRecord(next, ownerId, widgetId)
      const tx = (await db()).transaction(STORE, 'readwrite', { durability: 'strict' })
      try {
        assertMigration(await tx.store.get(migrationKey(ownerId)), ownerId, permit)
        const existing = await tx.store.get(key(ownerId, widgetId)) as JournalRecord | undefined
        if ((existing?.sequence ?? null) !== expectedSequence) { await tx.done; return false }
        if (next.sequence !== (expectedSequence ?? 0) + 1) { tx.abort(); throw new Error('Invalid widget journal revision.') }
        await tx.store.put(next, key(ownerId, widgetId))
        await tx.done
        return true
      } catch (error) {
        try { tx.abort() } catch { /* Already completed/aborted. */ }
        await tx.done.catch(() => {})
        throw error
      }
    }
  }
}
export const indexedDbJournalStorage: JournalStorage = journalStorage()

/** Owner-only enumeration includes closed widgets; foreign journals are never
 * read, changed, or deleted by an account's storage move. */
export async function listOwnerJournals(ownerId: string): Promise<JournalRecord[]> {
  const tx = (await db()).transaction(STORE, 'readonly')
  const records = await ownerRecords(tx.store, ownerId)
  await tx.done
  return records
}

/** The owner gate and every journal CAS share one strict transaction store, so
 * another tab cannot accept a write between the final sequence check and seal. */
export async function beginOwnerJournalMigration(ownerId: string) {
  const id = crypto.randomUUID(), gateKey = migrationKey(ownerId)
  const first = (await db()).transaction(STORE, 'readwrite', { durability: 'strict' })
  try {
    const previous = checkedMigration(await first.store.get(gateKey), ownerId)
    if (previous && previous.expiresAt > Date.now()) throw new Error('Widget storage is already moving in another window.')
    await first.store.put({ kind: 'owner-migration', ownerId, id, expiresAt: Date.now() + MIGRATION_LEASE_MS, sealed: false } satisfies OwnerMigration, gateKey)
    await first.done
  } catch (error) {
    try { first.abort() } catch { /* Already completed/aborted. */ }
    await first.done.catch(() => {})
    throw error
  }
  async function change(edit: (lease: OwnerMigration, store: typeof first.store) => Promise<void>) {
    const tx = (await db()).transaction(STORE, 'readwrite', { durability: 'strict' })
    try {
      const lease = checkedMigration(await tx.store.get(gateKey), ownerId)
      if (!lease || lease.id !== id || lease.expiresAt <= Date.now()) throw new Error('The widget storage move lease expired or changed. Please retry.')
      await edit(lease, tx.store)
      await tx.done
    } catch (error) {
      try { tx.abort() } catch { /* Already completed/aborted. */ }
      await tx.done.catch(() => {})
      throw error
    }
  }
  return {
    storage: journalStorage(id),
    async renew() { await change(async (lease, store) => { lease.expiresAt = Date.now() + MIGRATION_LEASE_MS; await store.put(lease, gateKey) }) },
    async seal(expected: readonly JournalRecord[]) {
      await change(async (lease, store) => {
        const actual = await ownerRecords(store, ownerId)
        const revisions = (records: readonly JournalRecord[]) => records.map(record => [record.widgetId, record.sequence]).sort(([left], [right]) => String(left).localeCompare(String(right)))
        if (JSON.stringify(revisions(actual)) !== JSON.stringify(revisions(expected))) throw new Error('Widget data changed during the storage move. Nothing was deleted; please retry.')
        lease.sealed = true
        lease.expiresAt = Date.now() + MIGRATION_LEASE_MS
        await store.put(lease, gateKey)
      })
    },
    async assertSealed() { await change(async lease => { if (!lease.sealed) throw new Error('Widget data was not sealed before the storage move.') }) },
    async release() {
      const tx = (await db()).transaction(STORE, 'readwrite', { durability: 'strict' })
      try {
        const lease = checkedMigration(await tx.store.get(gateKey), ownerId)
        if (lease?.id === id) await tx.store.delete(gateKey)
        await tx.done
      } catch (error) {
        try { tx.abort() } catch { /* Already completed/aborted. */ }
        await tx.done.catch(() => {})
        throw error
      }
    }
  }
}

/** Close handles without deleting the durable data (including on process restart). */
export async function closeJournalStorage(): Promise<void> {
  const current = database
  database = null
  if (current) (await current).close()
}
