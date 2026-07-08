// IndexedDB persistence for venue connections. Credentials live here (not in the
// localStorage dashboards blob) and never leave the browser except transiting the
// Nitro proxy for CORS-restricted venues.
//
// v2 model: records are keyed by a unique connection `id` (not by venue), so one
// venue can hold MANY connections — a demo and a live account, several
// sub-accounts, etc. A `venueId` index lists all connections for a venue. The
// v1->v2 upgrade rewrites each old per-venue record (keyPath 'providerId') into
// the new id-keyed Connection shape inside the single versionchange transaction.
//
// At rest, only the `credentials` map is AES-GCM-sealed under a non-extractable
// per-device key (see deviceVault); the rest of the record (id, venueId, label,
// accounts…) stays clear so the `id` keyPath and `venueId` index keep working.
// Reads transparently open the credentials and tolerate legacy plaintext records
// (sealLegacyConnections() migrates those in the background). Export/import cross
// the boundary in PLAINTEXT — the device key can't restore a value elsewhere, so
// backups/sync re-protect it (passphrase or server vault).

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { defaultConnectionLabel, normalizeConnection, type Connection, type ConnectionEnv } from './connectionTypes'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import { sealSecret, openSecret, isSealed, type SealedValue } from '~/utils/security/deviceVault'

const DB_NAME = 'nexow-connectors'
const DB_VERSION = 2
const STORE = 'connections'

/** On-disk shape: identical to a Connection except `credentials` is a sealed
 *  envelope. A legacy record (pre-encryption, or straight from the v1->v2 upgrade)
 *  still holds a plaintext credentials map, so reads accept either. */
type StoredConnection = Omit<Connection, 'credentials'> & {
  credentials: SealedValue | Record<string, string>
}

interface ConnectionDBSchema extends DBSchema {
  connections: {
    key: string
    value: StoredConnection
    indexes: { venueId: string }
  }
}

/** Decrypt a stored record's credentials (tolerating legacy plaintext) and
 *  normalize it to the one Connection shape every consumer expects. */
async function openConnection(rec: StoredConnection): Promise<Connection> {
  let credentials: Record<string, string> = {}
  if (isSealed(rec.credentials)) {
    try {
      credentials = JSON.parse(await openSecret(rec.credentials)) as Record<string, string>
    } catch (err) {
      // Undecryptable credentials (device key rotated/cleared) → keep the connection
      // visible but empty-credentialed rather than dropping it or crashing the list.
      console.warn('[nexow] could not decrypt connection credentials', rec.id, err)
      credentials = {}
    }
  } else if (rec.credentials && typeof rec.credentials === 'object') {
    credentials = rec.credentials as Record<string, string>
  }
  return normalizeConnection({ ...rec, credentials } as Connection)
}

/** Seal a Connection's credentials for storage, leaving all other fields clear. */
async function sealConnection(conn: Connection): Promise<StoredConnection> {
  const credentials = await sealSecret(JSON.stringify(conn.credentials ?? {}))
  return { ...conn, credentials }
}

/** The v1 record shape: one connection per venue, keyed by providerId. */
interface LegacyConnection {
  providerId: string
  apiKey: string
  meta?: Record<string, string>
  connectedAt?: number
}

function migrateLegacy(old: LegacyConnection): Connection {
  const env = old.meta?.environment
  const environment: ConnectionEnv = env === 'live' ? 'live' : env === 'practice' ? 'demo' : null
  // apiKey + any non-structural meta carry over as credentials; environment and
  // accountId become structured fields on the connection.
  const credentials: Record<string, string> = { apiKey: old.apiKey ?? '' }
  for (const [k, v] of Object.entries(old.meta ?? {})) {
    if (k !== 'environment' && k !== 'accountId') credentials[k] = String(v)
  }
  const accountId = old.meta?.accountId
  return {
    id: crypto.randomUUID(),
    venueId: old.providerId,
    label: defaultConnectionLabel(old.providerId, environment),
    environment,
    scope: 'both',
    credentials,
    accounts: accountId ? [{ id: accountId }] : [],
    defaultAccountId: accountId,
    status: 'active',
    connectedAt: old.connectedAt ?? Date.now()
  }
}

let dbPromise: Promise<IDBPDatabase<ConnectionDBSchema>> | null = null

function db(): Promise<IDBPDatabase<ConnectionDBSchema>> {
  if (!import.meta.client) {
    return Promise.reject(new Error('connectionDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB<ConnectionDBSchema>(DB_NAME, DB_VERSION, {
      async upgrade(database, oldVersion, _newVersion, tx) {
        // Fresh install — create the v2 store directly.
        if (oldVersion < 1) {
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('venueId', 'venueId')
          return
        }
        // v1 -> v2: read the old per-venue records via the upgrade transaction
        // BEFORE dropping the store, then re-insert them id-keyed. Only the
        // versionchange tx is awaited, so it stays open across the await.
        if (oldVersion < 2) {
          const legacy = (await tx.objectStore(STORE).getAll()) as unknown as LegacyConnection[]
          database.deleteObjectStore(STORE)
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('venueId', 'venueId')
          for (const old of legacy) {
            await store.put(migrateLegacy(old))
          }
        }
      },
      // See widgetDb.getDb: keep a future version bump from deadlocking against a
      // stale tab, and don't cache a failed open for the tab's lifetime.
      blocked() {
        console.warn('[nexow] connectionDb upgrade is blocked by another open Nexow tab — close it to continue.')
      },
      blocking() {
        void dbPromise?.then((d) => d.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        dbPromise = null
      }
    }).catch((err) => {
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

export async function listConnections(): Promise<Connection[]> {
  // First touch of this store also kicks off the plaintext->ciphertext sweep.
  // Decrypt + normalize on read: v2 records persisted before the accounts[] model
  // carried a single `accountId`; openConnection folds it into accounts[] so every
  // consumer sees one shape.
  autoSealLegacy()
  const recs = await (await db()).getAll(STORE)
  return Promise.all(recs.map(openConnection))
}

export async function getConnectionsByVenue(venueId: string): Promise<Connection[]> {
  autoSealLegacy()
  const recs = await (await db()).getAllFromIndex(STORE, 'venueId', venueId)
  return Promise.all(recs.map(openConnection))
}

/** Insert or update a connection (id is the key, already set on the record). The
 *  credentials are sealed before they hit disk. */
export async function saveConnection(conn: Connection): Promise<Connection> {
  const rec = await sealConnection(conn)
  await safeIdbWrite((await db()).put(STORE, rec), 'this connection')
  return conn
}

export async function deleteConnectionById(id: string): Promise<void> {
  await (await db()).delete(STORE, id)
}

// Backup export/import (SCALABILITY_FINDINGS #27). Credentials live here, so the
// bundle only includes these when the user opts in to exporting secrets. Export
// decrypts to plaintext Connections (see the module header for why the boundary is
// plaintext); import re-seals under this device's key.
export async function exportConnections(): Promise<Connection[]> {
  const recs = await (await db()).getAll(STORE)
  return Promise.all(recs.map(openConnection))
}

/** Replace all connections with the given (plaintext) records, re-sealing each
 *  record's credentials, in one transaction. */
export async function importConnections(rows: Connection[]): Promise<void> {
  const sealed = await Promise.all(rows.map(sealConnection))
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  await tx.store.clear()
  await Promise.all(sealed.map((r) => tx.store.put(r)))
  await tx.done
}

// Fire the migration at most once per tab, without blocking the triggering read.
// The "run once" latch lives at the call site; sealLegacyConnections() itself is
// always-scan and idempotent so it stays deterministically callable (e.g. tests).
let sweepStarted = false
function autoSealLegacy(): void {
  if (sweepStarted) return
  sweepStarted = true
  void sealLegacyConnections()
}

// Migration: re-seal any connection whose credentials are still plaintext
// (pre-encryption records, or freshly rewritten by the v1->v2 upgrade), so nothing
// sensitive lingers unencrypted on disk. Idempotent and best-effort — reads already
// tolerate legacy plaintext, so a failure just retries next session.
export async function sealLegacyConnections(): Promise<void> {
  try {
    const database = await db()
    const legacy = (await database.getAll(STORE)).filter((r) => !isSealed(r.credentials))
    if (!legacy.length) return
    const sealed = await Promise.all(legacy.map((r) => sealConnection(r as Connection)))
    const tx = database.transaction(STORE, 'readwrite')
    await Promise.all(sealed.map((r) => tx.store.put(r)))
    await tx.done
  } catch (err) {
    console.warn('[nexow] could not migrate legacy connections to encrypted storage', err)
  }
}
