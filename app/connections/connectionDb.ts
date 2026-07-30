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
//
// DUAL-BACKEND DISPATCH (cloud mode): metadata lives as 'connection' docs in the
// replicated cache/outbox (credentials STRIPPED, plus a `hasCredentials` flag);
// the credentials map itself lives in the server-encrypted vault under
// 'connection:<id>' and, for this tab, in the in-memory vaultCache plaintext map.
// A vault write failure fails the save loudly — a connection whose credentials
// exist only in tab memory would silently die on reload. In privacy/local mode
// the IndexedDB code below runs byte-identically to before.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { defaultConnectionLabel, legacyVenueIdsFor, normalizeConnection, type Connection, type ConnectionEnv } from './connectionTypes'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import {
  sealSecret,
  openSecret,
  isSealed,
  resealToActive,
  isVaultLockedSync,
  VaultLockedError,
  type SealedValue
} from '~/utils/security/deviceVault'
import { isCloudMode } from '~/sync/mode'
import { cacheGet, cacheGetAll } from '~/sync/cache'
import { enqueueDoc } from '~/sync/outbox'
import { connectionSecretName, parseConnectionCredentials } from '~/sync/vault'
import {
  hydrateVaultCache,
  vaultCachePeek,
  vaultCacheSet,
  vaultCacheDelete,
  surfaceVaultError
} from '~/sync/vaultCache'

/** Account switches re-fetch the vault through this (see useConnections.reloadFromStorage). */
export { resetVaultSecretsCache as resetConnectionSecretsCache } from '~/sync/vaultCache'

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
  let credentialsUnavailable = false
  if (isSealed(rec.credentials)) {
    try {
      credentials = JSON.parse(await openSecret(rec.credentials)) as Record<string, string>
    } catch (err) {
      // Undecryptable credentials (device key rotated/cleared) → keep the connection
      // visible but empty-credentialed rather than dropping it or crashing the list.
      // Mark it so the runtime refuses the call instead of sending nothing upstream.
      console.warn('[nexow] could not decrypt connection credentials', rec.id, err)
      credentials = {}
      credentialsUnavailable = true
    }
  } else if (rec.credentials && typeof rec.credentials === 'object') {
    credentials = rec.credentials as Record<string, string>
  }
  const conn = normalizeConnection({ ...rec, credentials } as Connection)
  if (credentialsUnavailable) conn.credentialsUnavailable = true
  return conn
}

/** Seal a Connection's credentials for storage, leaving all other fields clear.
 *  `credentialsUnavailable` is a transient runtime marker — never persist it, or a
 *  one-off decrypt failure would outlive the re-entry that fixed it. */
async function sealConnection(conn: Connection): Promise<StoredConnection> {
  const credentials = await sealSecret(JSON.stringify(conn.credentials ?? {}))
  const { credentialsUnavailable: _transient, ...rest } = conn
  return { ...rest, credentials }
}

// ---------------------------------------------------------------------------------
// Cloud driver — metadata docs in the replicated cache, credentials in the vault.
// ---------------------------------------------------------------------------------

/** The replicated 'connection' doc: a Connection with credentials stripped and a
 *  flag recording whether the vault holds a credentials map for it (so a device
 *  whose vault fetch failed still knows credentials EXIST and must not clobber). */
type ConnectionMetaDoc = Omit<Connection, 'credentials'> & { hasCredentials: boolean }

/** Rejoin one metadata doc with its vault credentials (empty when the vault is
 *  unreachable or holds nothing — the connection stays listed either way).
 *
 *  `hasCredentials` is what makes the two empty cases distinguishable: a doc that
 *  says the vault HOLDS secrets but whose vault read produced none is degraded, not
 *  keyless. Marking it here is what stops a doomed request being sent (and coming
 *  back as a venue-shaped 400) — see ~/connections/credentials. */
function openCloudConnection(doc: ConnectionMetaDoc): Connection {
  // Clone: the cache holds the canonical objects; callers/Vue must not mutate them.
  const { hasCredentials, ...meta } = structuredClone(doc)
  const raw = vaultCachePeek(connectionSecretName(doc.id))
  const credentials = (raw != null ? parseConnectionCredentials(raw) : null) ?? {}
  const conn = normalizeConnection({ ...meta, credentials } as Connection)
  if (hasCredentials && !Object.keys(credentials).length) conn.credentialsUnavailable = true
  return conn
}

/** Best-effort vault hydration for list reads: a dead vault degrades to
 *  metadata-with-empty-credentials (and warns), never to a missing/wiped list. */
async function hydrateVaultForListing(): Promise<void> {
  // App Lock: cloud credentials come from the SERVER vault under the session
  // cookie, so no device key gates them — skipping the fetch while locked is
  // what stops a locked app re-filling the plaintext cache the lock just
  // cleared. Connections still LIST (openCloudConnection marks them
  // credentialsUnavailable), exactly as on a vault that couldn't be reached.
  // Deliberately not an await on the unlock gate: boot lists connections, and
  // blocking here would hang the app before the keypad could render.
  if (isVaultLockedSync()) return
  try {
    await hydrateVaultCache()
  } catch (err) {
    console.warn('[nexow] cloud vault unavailable — listing connections without credentials', err)
  }
}

async function cloudListConnections(): Promise<Connection[]> {
  await hydrateVaultForListing()
  return cacheGetAll<ConnectionMetaDoc>('connection').map(openCloudConnection)
}

async function cloudSaveConnection(conn: Connection): Promise<Connection> {
  const secretName = connectionSecretName(conn.id)
  const credentials = conn.credentials ?? {}
  let hasCredentials = Object.keys(credentials).length > 0
  if (!hasCredentials && cacheGet<ConnectionMetaDoc>('connection', conn.id)?.hasCredentials
    && vaultCachePeek(secretName) == null) {
    // Degraded-hydration guard: this tab holds empty credentials only because it
    // couldn't READ the vault (e.g. a relabel while offline-to-vault). Keep the
    // stored secret and its flag rather than overwriting them with nothing.
    hasCredentials = true
  } else {
    try {
      // Vault FIRST, metadata second: if this throws, nothing was half-saved.
      await vaultCacheSet(secretName, JSON.stringify(credentials))
    } catch (err) {
      surfaceVaultError('save this connection', err)
      throw err
    }
  }
  // JSON-snapshot before it enters the cache/outbox: `conn` may be (or contain)
  // a reactive proxy from useConnections' state, and the cache must hold plain
  // structured-cloneable objects. `credentialsUnavailable` is transient — replicating
  // it would broadcast one device's vault outage to every other device.
  const { credentials: _creds, credentialsUnavailable: _transient, ...meta } = conn
  const doc = JSON.parse(JSON.stringify({ ...meta, hasCredentials })) as ConnectionMetaDoc
  enqueueDoc('connection', conn.id, doc)
  return conn
}

async function cloudDeleteConnection(id: string): Promise<void> {
  try {
    // Vault first: tombstoning the metadata before the secret delete succeeds
    // would orphan ciphertext in the cloud with no UI handle left to remove it.
    await vaultCacheDelete([connectionSecretName(id)])
  } catch (err) {
    surfaceVaultError('remove this connection', err)
    throw err
  }
  enqueueDoc('connection', id, null)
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
  if (isCloudMode()) return cloudListConnections()
  // First touch of this store also kicks off the plaintext->ciphertext sweep.
  // Decrypt + normalize on read: v2 records persisted before the accounts[] model
  // carried a single `accountId`; openConnection folds it into accounts[] so every
  // consumer sees one shape.
  autoSealLegacy()
  const recs = await (await db()).getAll(STORE)
  return Promise.all(recs.map(openConnection))
}

export async function getConnectionsByVenue(venueId: string): Promise<Connection[]> {
  if (isCloudMode()) return (await cloudListConnections()).filter((c) => c.venueId === venueId)
  autoSealLegacy()
  const store = await db()
  const recs = await store.getAllFromIndex(STORE, 'venueId', venueId)
  // Records stored before a venue rename sit under the OLD id in this index
  // (openConnection normalizes the id only on read) — sweep those rows too.
  for (const legacyId of legacyVenueIdsFor(venueId)) {
    recs.push(...(await store.getAllFromIndex(STORE, 'venueId', legacyId)))
  }
  return Promise.all(recs.map(openConnection))
}

/** Insert or update a connection (id is the key, already set on the record). The
 *  credentials are sealed before they hit disk (device key locally, server vault
 *  in cloud mode). Cloud mode THROWS when the vault write fails — the save must
 *  not "succeed" with credentials that exist only in this tab's memory. */
export async function saveConnection(conn: Connection): Promise<Connection> {
  if (isCloudMode()) return cloudSaveConnection(conn)
  const rec = await sealConnection(conn)
  await safeIdbWrite((await db()).put(STORE, rec), 'this connection')
  return conn
}

export async function deleteConnectionById(id: string): Promise<void> {
  if (isCloudMode()) return cloudDeleteConnection(id)
  await (await db()).delete(STORE, id)
}

// Backup export/import (SCALABILITY_FINDINGS #27). Credentials live here, so the
// bundle only includes these when the user opts in to exporting secrets. Export
// decrypts to plaintext Connections (see the module header for why the boundary is
// plaintext); import re-seals under this device's key.
export async function exportConnections(): Promise<Connection[]> {
  if (isCloudMode()) {
    // Unlike listing, an export THROWS on a dead vault: a backup / privacy-mode
    // move that silently dropped every credential must abort, not masquerade as
    // a complete safety copy. A locked vault aborts for the same reason — an
    // export is the one path that hands plaintext credentials straight out.
    if (isVaultLockedSync()) throw new VaultLockedError()
    await hydrateVaultCache()
    return cacheGetAll<ConnectionMetaDoc>('connection').map(openCloudConnection)
  }
  const recs = await (await db()).getAll(STORE)
  return Promise.all(recs.map(openConnection))
}

/** Replace all connections with the given (plaintext) records, re-sealing each
 *  record's credentials, in one transaction. Cloud mode upserts per connection
 *  (vault row + metadata doc); a vault failure aborts mid-import with everything
 *  already imported still consistent (each row saved atomically). */
export async function importConnections(rows: Connection[]): Promise<void> {
  if (isCloudMode()) {
    for (const row of rows) await cloudSaveConnection(normalizeConnection(row))
    return
  }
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

/** App-lock key rotation: re-seal every stored credentials envelope under the
 *  ACTIVE device key (see utils/security/appLock). Row-level failures are
 *  tolerated — an unopenable envelope was already dead and stays untouched — but
 *  a dead DB throws so the rotation keeps the retired key instead of orphaning
 *  this store. Legacy plaintext rows get sealed on the way through. */
export async function resealConnectionCredentialsAtRest(): Promise<void> {
  const database = await db()
  for (const rec of await database.getAll(STORE)) {
    try {
      if (isSealed(rec.credentials)) {
        const next = await resealToActive(rec.credentials)
        if (next && next !== rec.credentials) await database.put(STORE, { ...rec, credentials: next })
      } else if (rec.credentials && typeof rec.credentials === 'object') {
        await database.put(STORE, await sealConnection(rec as Connection))
      }
    } catch (err) {
      console.warn('[nexow] could not re-seal connection credentials', rec.id, err)
    }
  }
}
