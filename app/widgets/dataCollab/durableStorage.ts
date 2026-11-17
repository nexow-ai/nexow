import { openDB, type IDBPDatabase } from 'idb'
import { hasNativePersistence, requestNativePersistence } from '~/widgets/mobilePersistence/native'
import { validateSharedJournalRecord, type SharedJournalRecord, type SharedJournalStorage } from './durableJournal'

const DATABASE = 'nexow-shared-widget-journal'
const STORE = 'sessions'
let database: Promise<IDBPDatabase> | null = null
const sessionOf = (scope: string) => {
  if (!scope.startsWith('shared-data:') || scope.length <= 'shared-data:'.length) throw new Error('Invalid shared storage scope.')
  return scope.slice('shared-data:'.length)
}
function db() {
  database ??= openDB(DATABASE, 1, { upgrade(next) { next.createObjectStore(STORE) } })
  return database
}
const key = (ownerId: string, widgetId: string) => JSON.stringify([ownerId, widgetId])

/** A separate database and schema keep shared session data out of every personal
 *  widget's documents, including when the same source is open in both places. */
export const indexedDbSharedJournalStorage: SharedJournalStorage = {
  async read(ownerId, widgetId) {
    const raw = await (await db()).get(STORE, key(ownerId, widgetId))
    return raw === undefined ? null : validateSharedJournalRecord(raw, ownerId, sessionOf(widgetId))
  },
  async compareAndSet(ownerId, widgetId, expectedSequence, next) {
    validateSharedJournalRecord(next, ownerId, sessionOf(widgetId))
    const tx = (await db()).transaction(STORE, 'readwrite', { durability: 'strict' })
    const current = await tx.store.get(key(ownerId, widgetId)) as SharedJournalRecord | undefined
    if ((current?.sequence ?? null) !== expectedSequence) { await tx.done; return false }
    if (next.sequence !== (expectedSequence ?? 0) + 1) { tx.abort(); throw new Error('Invalid shared journal revision.') }
    await tx.store.put(next, key(ownerId, widgetId))
    await tx.done
    return true
  }
}

export const nativeSharedJournalStorage: SharedJournalStorage = {
  async read(ownerId, widgetId) {
    const raw = await requestNativePersistence<unknown>('read', { ownerId, widgetId })
    return raw === null ? null : validateSharedJournalRecord(raw, ownerId, sessionOf(widgetId))
  },
  async compareAndSet(ownerId, widgetId, expectedSequence, record) {
    validateSharedJournalRecord(record, ownerId, sessionOf(widgetId))
    return requestNativePersistence<boolean>('cas', { ownerId, widgetId, expectedSequence, record })
  }
}

export function sharedJournalStorage(): SharedJournalStorage {
  return hasNativePersistence() ? nativeSharedJournalStorage : indexedDbSharedJournalStorage
}
