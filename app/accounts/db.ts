// IndexedDB persistence for the on-device multi-account registry.
//
// Nexow keeps ONE live Supabase session (in the module's cookie) and ONE local
// workspace (widgets/dashboards in IndexedDB + prefs in localStorage). To let a
// user keep several accounts on the same device and switch between them, we
// remember, per account:
//   - identity metadata (email, @username, display name, avatar) for the switcher
//   - the Supabase session tokens, sealed at rest under the device key, so a
//     switch can re-activate the session silently (no password re-entry)
//   - a full snapshot of that account's local workspace (a backup bundle + the
//     account-scoped `nexow-sync-*` bookkeeping) so each account's dashboards,
//     widgets and connections stay isolated on the device.
//
// This DB is deliberately separate from `nexow-widgets`/`nexow-settings` so it is
// never swept by exportBundle/importBundle (which replace the ACTIVE account's
// workspace during a switch) — the registry must survive those wholesale swaps.

import { openDB, type IDBPDatabase } from 'idb'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import { isSealed, resealToActive, type SealedValue } from '~/utils/security/deviceVault'
import type { BackupBundle } from '~/backup'
import type { PlanKey } from '~/billing/plans'

/** Social + reputation counts cached on the switcher card.
 *  Friends and reputation need a live session to refresh; parked accounts
 *  keep the last value written while that account was active on this device. */
export interface StoredAccountStats {
  posts: number
  followers: number
  likes: number
  friends: number
  reputation: number
}

/** Public identity + presence metadata shown in the account switcher. */
export interface StoredAccount {
  userId: string
  email: string | null
  username: string | null
  displayName: string | null
  avatarUrl: string | null
  lastActiveAt: number
  /** Last-known social counts for the card grid. Optional — older rows omit it. */
  stats?: StoredAccountStats
  /**
   * Billing plan (`free` / `supporter` / `sponsor` / `partner`) cached while
   * this account was live. `credit_accounts` is owner-RLS, so parked rows keep
   * the last value rather than re-fetching under another session.
   */
  planKey?: PlanKey
}

/** A per-account snapshot of this device's local workspace. `bundle` is the same
 *  shape a backup export produces; `sync` carries the account-scoped
 *  `nexow-sync-*` localStorage keys (which the backup bundle intentionally omits). */
export interface AccountSnapshot {
  bundle: BackupBundle
  sync: Record<string, string>
}

const DB_NAME = 'nexow-accounts'
const DB_VERSION = 1
// Identity metadata for the switcher list, keyed by userId (in-line key).
const ACCOUNTS_STORE = 'accounts'
// Sealed Supabase session tokens, keyed by userId (out-of-line key).
const SESSIONS_STORE = 'sessions'
// Per-account local workspace snapshots, keyed by userId (out-of-line key).
const SNAPSHOTS_STORE = 'snapshots'
// Small key/value store — currently just the active userId.
const META_STORE = 'meta'

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('accountsDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(ACCOUNTS_STORE)) {
          database.createObjectStore(ACCOUNTS_STORE, { keyPath: 'userId' })
        }
        if (!database.objectStoreNames.contains(SESSIONS_STORE)) {
          database.createObjectStore(SESSIONS_STORE)
        }
        if (!database.objectStoreNames.contains(SNAPSHOTS_STORE)) {
          database.createObjectStore(SNAPSHOTS_STORE)
        }
        if (!database.objectStoreNames.contains(META_STORE)) {
          database.createObjectStore(META_STORE)
        }
      },
      // See widgetDb.getDb: don't let a future version bump deadlock against a
      // stale tab, and never cache a failed open for the tab's lifetime.
      blocked() {
        console.warn('[nexow] accountsDb upgrade is blocked by another open Nexow tab — close it to continue.')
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

/**
 * Read a stored row, accepting the shape written before mutual follows were
 * renamed from "contacts" to friends.
 *
 * The count only refreshes while an account is LIVE on this device, so a parked
 * account's card would otherwise read 0 friends until the next time someone
 * signs into it — which, for an account parked here, may be never. Reading the
 * legacy key costs one property lookup and the row corrects itself on its next
 * write.
 */
function hydrate(row: StoredAccount): StoredAccount
function hydrate(row: StoredAccount | undefined): StoredAccount | undefined
function hydrate(row: StoredAccount | undefined): StoredAccount | undefined {
  const stats = row?.stats as (StoredAccountStats & { contacts?: number }) | undefined
  if (!row || !stats) return row
  const hasLegacy = 'contacts' in stats
  // Current shape and nothing to strip — return the row as-is.
  if (typeof stats.friends === 'number' && !hasLegacy) return row
  const { contacts, ...rest } = stats
  return {
    ...row,
    stats: {
      ...rest,
      friends: typeof rest.friends === 'number' ? rest.friends : (contacts ?? 0)
    }
  }
}

export async function listAccounts(): Promise<StoredAccount[]> {
  const rows = (await (await db()).getAll(ACCOUNTS_STORE)) as StoredAccount[]
  return rows
    .map((row) => hydrate(row))
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
}

export async function getAccount(userId: string): Promise<StoredAccount | undefined> {
  return hydrate((await (await db()).get(ACCOUNTS_STORE, userId)) as StoredAccount | undefined)
}

export async function putAccount(row: StoredAccount): Promise<void> {
  // Rows often come straight out of the switcher's reactive state; a nested
  // Vue Proxy (`stats`) fails IndexedDB's structured clone with DataCloneError.
  // Flatten here so every caller is safe.
  const plain: StoredAccount = { ...row, stats: row.stats ? { ...row.stats } : undefined }
  await safeIdbWrite((async () => (await db()).put(ACCOUNTS_STORE, plain))(), 'your account')
}

export async function deleteAccount(userId: string): Promise<void> {
  const database = await db()
  const tx = database.transaction([ACCOUNTS_STORE, SESSIONS_STORE, SNAPSHOTS_STORE], 'readwrite')
  await Promise.all([
    tx.objectStore(ACCOUNTS_STORE).delete(userId),
    tx.objectStore(SESSIONS_STORE).delete(userId),
    tx.objectStore(SNAPSHOTS_STORE).delete(userId)
  ])
  await tx.done
}

export async function getSealedSession(userId: string): Promise<SealedValue | undefined> {
  return (await (await db()).get(SESSIONS_STORE, userId)) as SealedValue | undefined
}

/** Drop one account's sealed session (logout revokes the DEVICE's standing access
 *  to that account; the switcher row itself survives for prefilled re-entry). */
export async function deleteSealedSession(userId: string): Promise<void> {
  await (await db()).delete(SESSIONS_STORE, userId)
}

/** Drop one account's banked workspace snapshot. */
export async function deleteSnapshot(userId: string): Promise<void> {
  await (await db()).delete(SNAPSHOTS_STORE, userId)
}

export async function setSealedSession(userId: string, sealed: SealedValue): Promise<void> {
  await safeIdbWrite((async () => (await db()).put(SESSIONS_STORE, sealed, userId))(), 'your session')
}

/** App-lock key rotation: re-seal every banked session under the ACTIVE device
 *  key (see utils/security/appLock). Row-level failures are tolerated — an
 *  unopenable session just means that account signs in again — but a dead DB
 *  throws so the rotation keeps the retired key instead of orphaning this store. */
export async function resealSessionsAtRest(): Promise<void> {
  const database = await db()
  for (const userId of await database.getAllKeys(SESSIONS_STORE)) {
    try {
      const raw = await database.get(SESSIONS_STORE, userId)
      if (!isSealed(raw)) continue
      const next = await resealToActive(raw)
      if (next && next !== raw) await database.put(SESSIONS_STORE, next, userId)
    } catch (err) {
      console.warn('[nexow] could not re-seal banked session', userId, err)
    }
  }
}

export async function getSnapshot(userId: string): Promise<AccountSnapshot | undefined> {
  return (await (await db()).get(SNAPSHOTS_STORE, userId)) as AccountSnapshot | undefined
}

export async function putSnapshot(userId: string, snapshot: AccountSnapshot): Promise<void> {
  await safeIdbWrite((async () => (await db()).put(SNAPSHOTS_STORE, snapshot, userId))(), 'your workspace snapshot')
}

export async function getActiveUserId(): Promise<string | null> {
  return ((await (await db()).get(META_STORE, 'activeUserId')) as string | undefined) ?? null
}

export async function setActiveUserId(userId: string | null): Promise<void> {
  const database = await db()
  if (userId == null) await database.delete(META_STORE, 'activeUserId')
  else await safeIdbWrite((async () => database.put(META_STORE, userId, 'activeUserId'))(), 'your account')
}
