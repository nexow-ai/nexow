// IndexedDB persistence for app-level secrets (currently the user's own Anthropic
// API key for "private mode"). Mirrors connectionDb.ts: secrets live here rather
// than in the localStorage dashboards blob, and never leave the browser except —
// in private mode — going straight to api.anthropic.com.
//
// At rest the value is AES-GCM ciphertext sealed under a non-extractable per-device
// key (see deviceVault): nothing usable sits in IndexedDB/DevTools/a profile copy.
// Reads transparently decrypt, and tolerate legacy plaintext written before
// encryption existed (sealLegacySecrets() migrates those in the background). The
// export/import boundary works in PLAINTEXT — a device-bound sealed value can't be
// restored elsewhere, so backups/sync re-protect it via passphrase or server vault.
//
// DUAL-BACKEND DISPATCH (cloud mode): secrets live in the server-encrypted vault
// (user_secrets — the BYOK key under the name 'anthropic') and in the tab's
// vaultCache plaintext map, shared with connectionDb's 'connection:<id>' rows.
// In privacy/local mode the IndexedDB code below runs byte-identically to before.

import { openDB, type IDBPDatabase } from 'idb'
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
import {
  hydrateVaultCache,
  vaultCachePeek,
  vaultCacheEntries,
  vaultCacheSet,
  vaultCacheDelete,
  surfaceVaultError
} from '~/sync/vaultCache'

/** Vault rows owned by connectionDb (credentials of one connection) — excluded
 *  from this module's export view so a bundle never carries them twice (they ride
 *  in bundle.connections via exportConnections). */
const CONNECTION_SECRET_PREFIX = 'connection:'

const DB_NAME = 'nexow-settings'
const DB_VERSION = 1
const STORE = 'secrets'

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('settingsDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE)
        }
      },
      // See widgetDb.getDb: keep a future version bump from deadlocking against a
      // stale tab, and don't cache a failed open for the tab's lifetime.
      blocked() {
        console.warn('[nexow] settingsDb upgrade is blocked by another open Nexow tab — close it to continue.')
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

export async function getSecret(name: string): Promise<string | undefined> {
  if (isCloudMode()) {
    // App Lock: cloud secrets come from the SERVER vault under the session
    // cookie, so no device key gates them — this check is what stops a locked
    // app from re-fetching plaintext keys (and re-filling the cache the lock
    // just cleared). It refuses rather than awaiting the unlock gate: boot runs
    // through here, and a blocking read would hang the app before the keypad
    // could render. Absent-while-locked matches the dead-vault behavior below.
    if (isVaultLockedSync()) return undefined
    // A dead vault reads as absent (matching the undecryptable-key behavior
    // below) — never throw up through the AI init path, never wipe anything.
    try {
      await hydrateVaultCache()
    } catch (err) {
      console.warn('[nexow] could not load secrets from the cloud vault', name, err)
      return undefined
    }
    return vaultCachePeek(name)
  }
  // First touch of this store is also where we sweep any pre-encryption plaintext
  // into ciphertext; fire-and-forget so a read never waits on the migration.
  autoSealLegacy()
  const raw = await (await db()).get(STORE, name)
  if (raw == null) return undefined
  if (isSealed(raw)) {
    try {
      return await openSecret(raw)
    } catch (err) {
      // A key we can't decrypt (rotated/cleared device key) is effectively absent —
      // don't let it throw up through the AI init path.
      console.warn('[nexow] could not decrypt stored secret', name, err)
      return undefined
    }
  }
  // Legacy plaintext written before at-rest encryption existed.
  return typeof raw === 'string' ? raw : undefined
}

export async function setSecret(name: string, value: string): Promise<void> {
  if (isCloudMode()) {
    // A failed vault write must fail the save loudly — a key living only in tab
    // memory would silently vanish on reload.
    try {
      await vaultCacheSet(name, value)
    } catch (err) {
      surfaceVaultError('save your API key', err)
      throw err
    }
    return
  }
  const sealed = await sealSecret(value)
  // A dropped key is the worst silent-loss outcome — surface a failed write.
  await safeIdbWrite((await db()).put(STORE, sealed, name), 'your API key')
}

export async function deleteSecret(name: string): Promise<void> {
  if (isCloudMode()) {
    try {
      await vaultCacheDelete([name])
    } catch (err) {
      surfaceVaultError('remove your API key', err)
      throw err
    }
    return
  }
  await (await db()).delete(STORE, name)
}

// Fire the migration at most once per tab, without blocking the triggering read.
// The "run once" latch lives here at the call site; sealLegacySecrets() itself is
// always-scan and idempotent so it stays deterministically callable (e.g. tests).
let sweepStarted = false
function autoSealLegacy(): void {
  if (sweepStarted) return
  sweepStarted = true
  void sealLegacySecrets()
}

// Migration: re-seal any secrets persisted as plaintext before at-rest encryption
// shipped, so nothing lingers unencrypted on disk. Idempotent and best-effort —
// reads already tolerate legacy plaintext, so a failure here is non-fatal.
export async function sealLegacySecrets(): Promise<void> {
  try {
    const database = await db()
    const keys = await database.getAllKeys(STORE)
    const pending: { name: IDBValidKey; sealed: SealedValue }[] = []
    for (const k of keys) {
      const raw = await database.get(STORE, k)
      if (typeof raw === 'string') pending.push({ name: k, sealed: await sealSecret(raw) })
    }
    if (!pending.length) return
    const tx = database.transaction(STORE, 'readwrite')
    await Promise.all(pending.map((p) => tx.store.put(p.sealed, p.name)))
    await tx.done
  } catch (err) {
    console.warn('[nexow] could not migrate legacy secrets to encrypted storage', err)
  }
}

/** App-lock key rotation: re-seal every stored secret under the ACTIVE device
 *  key (see utils/security/appLock). Row-level failures are tolerated — an
 *  unopenable row was already dead and stays untouched — but a dead DB throws so
 *  the rotation keeps the retired key instead of orphaning this store. Legacy
 *  plaintext rows get sealed on the way through, same as sealLegacySecrets. */
export async function resealSecretsAtRest(): Promise<void> {
  const database = await db()
  for (const k of await database.getAllKeys(STORE)) {
    try {
      const raw = await database.get(STORE, k)
      const next = isSealed(raw) ? await resealToActive(raw) : typeof raw === 'string' ? await sealSecret(raw) : null
      if (next && next !== raw) await database.put(STORE, next, k)
    } catch (err) {
      console.warn('[nexow] could not re-seal stored secret', k, err)
    }
  }
}

// Backup export/import (SCALABILITY_FINDINGS #27). These are secrets (the BYOK
// Anthropic key), so the bundle only includes them when the user opts in. The
// bundle carries PLAINTEXT: the at-rest device key is non-exportable and would be
// meaningless on a restore target, so export decrypts and the transport layer
// (passphrase for a backup file, server vault for cloud sync) re-protects it.
export async function exportSecrets(): Promise<{ name: string; value: string }[]> {
  if (isCloudMode()) {
    // Exporting is the one path that would hand plaintext keys straight out, so
    // a locked vault aborts LOUDLY here rather than quietly returning none.
    if (isVaultLockedSync()) throw new VaultLockedError()
    // THROWS on a dead vault (unlike getSecret): a backup / privacy-mode move
    // that silently dropped the BYOK key must abort, not pose as complete.
    await hydrateVaultCache()
    return vaultCacheEntries()
      .filter(([name]) => !name.startsWith(CONNECTION_SECRET_PREFIX))
      .map(([name, value]) => ({ name, value }))
  }
  const database = await db()
  const keys = await database.getAllKeys(STORE)
  const out: { name: string; value: string }[] = []
  for (const k of keys) {
    const raw = await database.get(STORE, k)
    let value: string | undefined
    if (isSealed(raw)) {
      try {
        value = await openSecret(raw)
      } catch {
        value = undefined // undecryptable → drop rather than export garbage
      }
    } else if (typeof raw === 'string') {
      value = raw
    }
    if (value != null) out.push({ name: String(k), value })
  }
  return out
}

/** Replace all secrets with the given (plaintext) records, re-sealing each under
 *  this device's key, in one transaction. Cloud mode upserts each row into the
 *  vault instead (no clear: connection credentials share the vault namespace and
 *  must survive a settings-secrets import). */
export async function importSecrets(rows: { name: string; value: string }[]): Promise<void> {
  if (isCloudMode()) {
    try {
      for (const r of rows) await vaultCacheSet(r.name, r.value)
    } catch (err) {
      surfaceVaultError('restore your API key', err)
      throw err
    }
    return
  }
  const sealed = await Promise.all(rows.map(async (r) => ({ name: r.name, value: await sealSecret(r.value) })))
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  await tx.store.clear()
  await Promise.all(sealed.map((r) => tx.store.put(r.value, r.name)))
  await tx.done
}
