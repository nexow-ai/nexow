// Encrypt-at-rest for the client-side secret stores: the BYOK Anthropic key
// (settingsDb), connector credentials (connectionDb), banked account sessions
// (accountsDb) and recovery-snapshot credentials (backup/recovery). Values are
// sealed with a per-device AES-GCM key; WebCrypto never exposes its raw bytes to
// script, so the key can't be lifted off disk or exfiltrated by code in this
// origin.
//
// KEY REGISTRY. The keyring holds one ACTIVE key plus (transiently, mid-rotation)
// the key it is replacing. Two kinds of record exist:
//   - 'plain'   — a non-extractable CryptoKey persisted as-is (the pre-App-Lock
//                 model, and the model whenever App Lock is off). Usable the
//                 moment the DB opens.
//   - 'wrapped' — the key's raw bytes AES-GCM-encrypted under a KEK derived from
//                 the user's 4-digit App Lock PIN (PBKDF2-SHA256). At rest the
//                 keyring holds ONLY ciphertext: until the PIN is entered nothing
//                 on disk can decrypt the sealed stores. The unwrapped key lives
//                 in tab memory only (imported non-extractable) and is dropped on
//                 lock, so "locked" is a cryptographic state, not a UI state.
// Each sealed envelope records which key sealed it (`k`, absent = the legacy v1
// key), so reads stay correct while a rotation between keys is in flight.
//
// LOCK SEMANTICS. While the active key is wrapped and not yet unwrapped:
//   - openSecret() WAITS on the unlock gate — a read that ran before the user
//     typed the PIN must resume with the right answer afterwards, not conclude
//     "no key" and cache that lie (e.g. the BYOK init path).
//   - sealSecret() THROWS VaultLockedError — writers must fail fast; every seal
//     call site already tolerates failure, and a boot path that silently waited
//     here (useAccounts session banking) would stall the whole boot chain.
//
// What App Lock does NOT buy: protection against ACTIVE code running in this
// origin while the vault is unlocked (XSS can call openSecret the same way the
// app does — that is a CSP/dependency problem), and a 4-digit PIN is only ~10k
// guesses for an attacker who copies the profile and brute-forces the KDF
// offline. It DOES make a stolen browser profile / DevTools session on a locked
// vault yield ciphertext only. This mirrors, on the client, what
// server/utils/secretBox.ts does for the server-side vault.
//
// The key is device-bound (plain: non-extractable; wrapped: never persisted
// unwrapped), so a sealed value is meaningless on any other device. Anything
// that must travel (a backup file, cloud sync) is DECRYPTED at the store
// boundary (export*/import*) and re-protected by the transport layer. Nothing
// outside the store modules ever holds a SealedValue.

import { openDB, type IDBPDatabase } from 'idb'

const KEY_DB = 'nexow-keyring'
const KEY_STORE = 'keys'
/** Device-local hint that App Lock is on, so `isVaultLockedSync()` has a truthful
 *  answer from the very first import — before the async keyring read lands. It
 *  lives here (not in appLock) because the cloud read paths need it synchronously
 *  and must not import the orchestration layer. The keyring stays the authority;
 *  a stale hint self-corrects on the first `armVaultGateIfLocked()`. */
export const APP_LOCK_HINT_KEY = 'nexow-applock'
/** Device-local "don't ask again until" unix-ms. Paired with a session-unlock
 *  key in the keyring so a reload mid-window does not put the glass back up. */
export const APP_LOCK_SKIP_HINT_KEY = 'nexow-applock-skip'
/** Pre-registry key id: a BARE non-extractable CryptoKey stored under this id
 *  (not a KeyRecord envelope). Kept readable forever so old installs just work. */
const LEGACY_KEY_ID = 'device-aesgcm-v1'
/** Reserved row for the registry metadata — never a key id. */
const META_ID = 'vault-meta'
/** Reserved row: a time-limited plain copy of the active key, used only while
 *  a "don't ask again" window is live. Excluded from rotation cleanup. */
const SESSION_UNLOCK_ID = 'session-unlock'
const ALGO = 'AES-GCM'
const IV_BYTES = 12
const SALT_BYTES = 16
/** PBKDF2-SHA256 work factor for the PIN KEK. A 4-digit space is small no matter
 *  what, so this buys seconds-per-guess, not safety margins — the UI throttle
 *  (appLock) is the other half. Stored per wrapped record so it can be raised
 *  later without breaking existing keyrings. */
const PBKDF2_ITERS = 800_000
let pbkdf2Iters = PBKDF2_ITERS

/** A sealed secret. `_nxsealed` tags the envelope so a store can tell it apart from
 *  a legacy plaintext value written before at-rest encryption existed. */
export interface SealedValue {
  _nxsealed: 1
  /** base64 ciphertext (includes the GCM auth tag). */
  ct: string
  /** base64 96-bit IV, freshly random per seal. */
  iv: string
  /** Registry id of the key that sealed this value. Absent = the legacy v1 key. */
  k?: string
}

/** Thrown by sealSecret while the vault is PIN-locked. Every seal call site
 *  already treats a failed seal as "couldn't persist this secret" — this just
 *  makes the locked case fail fast instead of stalling a boot path. */
export class VaultLockedError extends Error {
  constructor() {
    super('device vault is locked')
    this.name = 'VaultLockedError'
  }
}

/** Attempt/backoff bookkeeping for the App Lock PIN, persisted so a reload
 *  doesn't reset the throttle. Policy lives in utils/security/appLock. */
export interface VaultLockMeta {
  failCount: number
  /** unix ms before which unlock attempts are refused (0 = no cooldown). */
  lockedUntil: number
  /** Auto-lock after this many ms of inactivity. 0/absent = only lock manually. */
  autoLockMs?: number
  /** Last-chosen "don't ask again" duration in ms. null/absent = none selected. */
  skipMs?: number | null
  /** unix ms until which this device stays unlocked. null/0 = no skip window. */
  skipUntil?: number | null
}

export interface VaultMeta {
  activeKeyId: string
  /** Present iff the active key is PIN-wrapped (App Lock enabled). */
  lock?: VaultLockMeta
}

interface PlainKeyRecord {
  kind: 'plain'
  key: CryptoKey
}
interface WrappedKeyRecord {
  kind: 'wrapped'
  /** base64 AES-GCM ciphertext of the raw 256-bit device key, under the PIN KEK. */
  ct: string
  iv: string
  salt: string
  iters: number
}
type KeyRecord = PlainKeyRecord | WrappedKeyRecord

/** Type guard: is this stored value a sealed envelope (vs a legacy plaintext one)? */
export function isSealed(v: unknown): v is SealedValue {
  return (
    !!v &&
    typeof v === 'object' &&
    (v as SealedValue)._nxsealed === 1 &&
    typeof (v as SealedValue).ct === 'string' &&
    typeof (v as SealedValue).iv === 'string'
  )
}

// ---------------------------------------------------------------------------------
// Module state (per tab). keyCache holds plain keys AND unwrapped wrapped keys;
// locking drops the wrapped entries and re-arms the gate.
// ---------------------------------------------------------------------------------

let dbPromise: Promise<IDBPDatabase> | null = null
let metaPromise: Promise<VaultMeta> | null = null
const keyCache = new Map<string, { key: CryptoKey; wrapped: boolean }>()
let gate: { promise: Promise<void>; resolve: () => void } | null = null

/** Synchronous mirror of "the active key is wrapped and not in memory", seeded
 *  from the hint so it can't read `false` during the boot window. */
let lockedNow = readAppLockLockedHint()

/** Live skip-until timestamp from the first-paint hint (0 = none / expired). */
export function readSkipUntilHint(): number {
  if (!import.meta.client) return 0
  try {
    const n = Number(localStorage.getItem(APP_LOCK_SKIP_HINT_KEY) || '')
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

export function setSkipUntilHint(until: number | null | undefined): void {
  if (!import.meta.client) return
  try {
    if (until && until > Date.now()) localStorage.setItem(APP_LOCK_SKIP_HINT_KEY, String(until))
    else localStorage.removeItem(APP_LOCK_SKIP_HINT_KEY)
  } catch {
    /* private-mode storage failures only cost the first-paint skip */
  }
}

/**
 * Should the glass cover the first paint? The enabled hint is not enough: a
 * live skip window means this device is still unlocked, so flashing the pad
 * (and holding the boot) would ask for a PIN the user was told not to type.
 */
export function readAppLockLockedHint(): boolean {
  if (!import.meta.client) return false
  try {
    if (localStorage.getItem(APP_LOCK_HINT_KEY) !== '1') return false
    return readSkipUntilHint() <= Date.now()
  } catch {
    return false
  }
}

/**
 * Is the vault locked, answered WITHOUT awaiting IndexedDB?
 *
 * The cloud-mode secret readers need this: they fetch from the server vault with
 * the session cookie and never touch a device key, so nothing else would stop
 * them re-filling the plaintext cache while the glass is up. They must not
 * *await* the unlock gate either — boot runs through those same readers, and the
 * lock UI only exists inside the app tree, so a blocking read would deadlock the
 * app before the keypad could render.
 */
export function isVaultLockedSync(): boolean {
  return lockedNow
}

function keyDb(): Promise<IDBPDatabase> {
  if (!import.meta.client) return Promise.reject(new Error('deviceVault is client-only'))
  if (!dbPromise) {
    dbPromise = openDB(KEY_DB, 1, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(KEY_STORE)) database.createObjectStore(KEY_STORE)
      },
      // Mirror the other DB modules: don't deadlock a future upgrade, don't cache a
      // dead/failed handle.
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

function armGate(): void {
  lockedNow = true
  if (!gate) {
    let resolve!: () => void
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    gate = { promise, resolve }
  }
}

function releaseGate(): void {
  lockedNow = false
  gate?.resolve()
  gate = null
}

// ---------------------------------------------------------------------------------
// Registry metadata
// ---------------------------------------------------------------------------------

/** The registry metadata. No stored row (an install predating App Lock, or a
 *  fresh one) means "the legacy plain key is active". Cached per tab —
 *  invalidated by invalidateVaultCaches() when another tab rotates keys. */
export function getVaultMeta(): Promise<VaultMeta> {
  if (!metaPromise) {
    metaPromise = (async () => {
      const database = await keyDb()
      const stored = (await database.get(KEY_STORE, META_ID)) as VaultMeta | undefined
      return stored ?? { activeKeyId: LEGACY_KEY_ID }
    })().catch((err) => {
      metaPromise = null
      throw err
    })
  }
  return metaPromise
}

export async function putVaultMeta(meta: VaultMeta): Promise<void> {
  const database = await keyDb()
  await database.put(KEY_STORE, meta, META_ID)
  metaPromise = Promise.resolve(meta)
}

/** Drop this tab's cached view of the registry (meta + which keys exist). Called
 *  after another tab rotates keys (BroadcastChannel 'config'). Unwrapped keys
 *  already in memory stay usable — a rotation away from them deletes their
 *  records, and reads by key-id fall back to the record store anyway. */
export function invalidateVaultCaches(): void {
  metaPromise = null
}

/** Is the vault PIN-locked right now (active key wrapped and not in memory)? */
export async function vaultLocked(): Promise<boolean> {
  try {
    const meta = await getVaultMeta()
    if (keyCache.has(meta.activeKeyId)) return false
    const rec = await readKeyRecord(meta.activeKeyId)
    return rec?.kind === 'wrapped'
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------------
// Key material
// ---------------------------------------------------------------------------------

async function readKeyRecord(id: string): Promise<KeyRecord | null> {
  const database = await keyDb()
  const raw = (await database.get(KEY_STORE, id)) as KeyRecord | CryptoKey | undefined
  if (!raw) return null
  // The legacy row is a bare CryptoKey, not a record envelope.
  if (typeof (raw as KeyRecord).kind !== 'string') return { kind: 'plain', key: raw as CryptoKey }
  return raw as KeyRecord
}

/**
 * The legacy per-device key: load the persisted one, or generate + store a fresh
 * non-extractable key on first use. The generate branch re-checks inside the
 * write transaction so a first-run race between two tabs can't leave one tab
 * encrypting under a key the other already replaced — whoever persisted first
 * wins and both adopt it.
 */
async function ensureLegacyKey(): Promise<CryptoKey> {
  const cached = keyCache.get(LEGACY_KEY_ID)
  if (cached) return cached.key
  const database = await keyDb()
  const existing = (await database.get(KEY_STORE, LEGACY_KEY_ID)) as CryptoKey | undefined
  if (existing) {
    keyCache.set(LEGACY_KEY_ID, { key: existing, wrapped: false })
    return existing
  }
  const key = await crypto.subtle.generateKey({ name: ALGO, length: 256 }, false, ['encrypt', 'decrypt'])
  const tx = database.transaction(KEY_STORE, 'readwrite')
  const raced = (await tx.store.get(LEGACY_KEY_ID)) as CryptoKey | undefined
  if (raced) {
    await tx.done
    keyCache.set(LEGACY_KEY_ID, { key: raced, wrapped: false })
    return raced
  }
  await tx.store.put(key, LEGACY_KEY_ID)
  await tx.done
  keyCache.set(LEGACY_KEY_ID, { key, wrapped: false })
  return key
}

/** Resolve a key by registry id for DECRYPTION. A wrapped key that isn't in
 *  memory waits on the unlock gate (when armed) so pre-PIN reads resume correctly
 *  after unlock; with no gate armed — or when unlock didn't produce THIS key (a
 *  crashed rotation's straggler) — it throws, and the caller's existing
 *  "undecryptable = absent" handling takes over. */
async function keyForOpen(id: string, wait: boolean): Promise<CryptoKey> {
  const cached = keyCache.get(id)
  if (cached) return cached.key
  if (id === LEGACY_KEY_ID) {
    // ensureLegacyKey would CREATE a fresh key on a wiped keyring; a fresh key
    // can't open anything, so only adopt one that actually exists.
    const rec = await readKeyRecord(LEGACY_KEY_ID)
    if (!rec || rec.kind !== 'plain') throw new Error('unknown vault key')
    keyCache.set(id, { key: rec.key, wrapped: false })
    return rec.key
  }
  const rec = await readKeyRecord(id)
  if (!rec) throw new Error('unknown vault key')
  if (rec.kind === 'plain') {
    keyCache.set(id, { key: rec.key, wrapped: false })
    return rec.key
  }
  if (wait && gate) {
    await gate.promise
    const unlocked = keyCache.get(id)
    if (unlocked) return unlocked.key
  }
  throw new VaultLockedError()
}

/** Resolve the ACTIVE key for ENCRYPTION. Never waits: a locked vault refuses
 *  writes immediately (see module header). */
async function keyForSeal(): Promise<{ id: string; key: CryptoKey }> {
  const meta = await getVaultMeta()
  const id = meta.activeKeyId
  const cached = keyCache.get(id)
  if (cached) return { id, key: cached.key }
  if (id === LEGACY_KEY_ID) return { id, key: await ensureLegacyKey() }
  const rec = await readKeyRecord(id)
  if (!rec) {
    // The active record vanished (wiped keyring with stale meta) — self-heal by
    // falling back to the legacy plain key rather than bricking every seal.
    await putVaultMeta({ activeKeyId: LEGACY_KEY_ID })
    return { id: LEGACY_KEY_ID, key: await ensureLegacyKey() }
  }
  if (rec.kind === 'plain') {
    keyCache.set(id, { key: rec.key, wrapped: false })
    return { id, key: rec.key }
  }
  throw new VaultLockedError()
}

function toB64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function deriveKek(pin: string, salt: Uint8Array, iters: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin) as BufferSource, 'PBKDF2', false, [
    'deriveKey'
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: iters, hash: 'SHA-256' },
    base,
    { name: ALGO, length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// ---------------------------------------------------------------------------------
// Seal / open — the API every secret store uses
// ---------------------------------------------------------------------------------

/** Encrypt a plaintext string under the active device key. Fresh random IV each
 *  call. Throws VaultLockedError while PIN-locked (writers fail fast). */
export async function sealSecret(plaintext: string): Promise<SealedValue> {
  const { id, key } = await keyForSeal()
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = new TextEncoder().encode(plaintext)
  const buf = await crypto.subtle.encrypt({ name: ALGO, iv: iv as BufferSource }, key, data as BufferSource)
  const sealed: SealedValue = { _nxsealed: 1, ct: toB64(new Uint8Array(buf)), iv: toB64(iv) }
  // Legacy-shaped envelopes stay byte-compatible with pre-registry builds.
  if (id !== LEGACY_KEY_ID) sealed.k = id
  return sealed
}

/** Decrypt what sealSecret produced. While the vault is PIN-locked this WAITS for
 *  the unlock; it throws on a GCM auth-tag mismatch (tampered ciphertext, or a
 *  value sealed by a different device's key) — callers treat that as an
 *  unusable/absent secret rather than crashing. */
export async function openSecret(v: SealedValue): Promise<string> {
  return openSecretWith(v, true)
}

async function openSecretWith(v: SealedValue, wait: boolean): Promise<string> {
  const key = await keyForOpen(v.k ?? LEGACY_KEY_ID, wait)
  const buf = await crypto.subtle.decrypt(
    { name: ALGO, iv: fromB64(v.iv) as BufferSource },
    key,
    fromB64(v.ct) as BufferSource
  )
  return new TextDecoder().decode(buf)
}

/**
 * Re-encrypt one envelope under the ACTIVE key (the rotation primitive behind
 * enabling/disabling App Lock). Returns the input unchanged when it's already
 * under the active key, and null when the value can't be opened — the caller
 * leaves the stored row untouched; an unopenable row was already dead. Never
 * waits on the gate: rotations run with the vault unlocked, and a straggler from
 * a crashed rotation must not hang the sweep.
 */
export async function resealToActive(v: SealedValue): Promise<SealedValue | null> {
  const meta = await getVaultMeta()
  if ((v.k ?? LEGACY_KEY_ID) === meta.activeKeyId) return v
  let plain: string
  try {
    plain = await openSecretWith(v, false)
  } catch {
    return null
  }
  return sealSecret(plain)
}

// ---------------------------------------------------------------------------------
// App Lock lifecycle primitives (orchestrated by utils/security/appLock)
// ---------------------------------------------------------------------------------

/**
 * Rotate to a fresh PIN-wrapped active key. The raw key bytes exist only inside
 * this function: wrapped for the keyring, imported non-extractable for this tab,
 * then zeroed. The caller (appLock) re-seals the stores and deletes the previous
 * key afterwards. This tab stays unlocked — the user just typed the PIN.
 */
export async function createWrappedActiveKey(pin: string): Promise<string> {
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const kek = await deriveKek(pin, salt, pbkdf2Iters)
  const ct = await crypto.subtle.encrypt({ name: ALGO, iv: iv as BufferSource }, kek, raw as BufferSource)
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, ALGO, false, ['encrypt', 'decrypt'])
  raw.fill(0)
  const id = `dk-${crypto.randomUUID()}`
  const record: WrappedKeyRecord = {
    kind: 'wrapped',
    ct: toB64(new Uint8Array(ct)),
    iv: toB64(iv),
    salt: toB64(salt),
    iters: pbkdf2Iters
  }
  const database = await keyDb()
  await database.put(KEY_STORE, record, id)
  const prev = await getVaultMeta()
  // New key material voids any live skip window — the session-unlock row was
  // the previous key, and keeping skipUntil would skip the PIN into a vault
  // this tab can no longer open.
  await clearSessionUnlock()
  setSkipUntilHint(null)
  const prevLock = prev.lock
  await putVaultMeta({
    activeKeyId: id,
    lock: prevLock
      ? { ...prevLock, skipUntil: null, failCount: 0, lockedUntil: 0 }
      : { failCount: 0, lockedUntil: 0 }
  })
  keyCache.set(id, { key, wrapped: true })
  releaseGate()
  return id
}

/** Rotate to a fresh plain (non-extractable) active key — disabling App Lock, or
 *  re-arming a wiped keyring. The caller re-seals the stores afterwards. */
export async function createPlainActiveKey(): Promise<string> {
  const key = await crypto.subtle.generateKey({ name: ALGO, length: 256 }, false, ['encrypt', 'decrypt'])
  const id = `dk-${crypto.randomUUID()}`
  const database = await keyDb()
  await database.put(KEY_STORE, { kind: 'plain', key } satisfies PlainKeyRecord, id)
  await clearSessionUnlock()
  setSkipUntilHint(null)
  await putVaultMeta({ activeKeyId: id })
  keyCache.set(id, { key, wrapped: false })
  releaseGate()
  return id
}

/**
 * Try a PIN against every wrapped record (not just the active one, so envelopes
 * from a crashed rotation stay reachable when both generations share the PIN).
 * True iff the ACTIVE key ended up unwrapped — the gate releases and pending
 * openSecret() calls resume. A wrong PIN surfaces as a KEK that fails the GCM
 * auth check; there is deliberately no cheaper verifier for an attacker to probe.
 */
export async function tryUnlockVault(pin: string): Promise<boolean> {
  const meta = await getVaultMeta()
  const database = await keyDb()
  const ids = (await database.getAllKeys(KEY_STORE)).map(String)
  // The active record is ALWAYS re-tested, even when its key already sits in
  // memory — this doubles as "verify the current PIN" for the settings flows,
  // and a cached key must never make a wrong PIN read as correct.
  let activeUnwrapped = false
  for (const id of ids) {
    if (id === META_ID || id === SESSION_UNLOCK_ID) continue
    const rec = await readKeyRecord(id)
    if (rec?.kind !== 'wrapped') continue
    if (keyCache.has(id) && id !== meta.activeKeyId) continue
    try {
      const kek = await deriveKek(pin, fromB64(rec.salt), rec.iters)
      const raw = await crypto.subtle.decrypt(
        { name: ALGO, iv: fromB64(rec.iv) as BufferSource },
        kek,
        fromB64(rec.ct) as BufferSource
      )
      const key = await crypto.subtle.importKey('raw', raw, ALGO, false, ['encrypt', 'decrypt'])
      new Uint8Array(raw).fill(0)
      keyCache.set(id, { key, wrapped: true })
      if (id === meta.activeKeyId) activeUnwrapped = true
    } catch {
      /* wrong PIN for this record — GCM auth failed */
    }
  }
  if (activeUnwrapped) releaseGate()
  return activeUnwrapped
}

/** Drop every unwrapped key from tab memory and re-arm the gate. From here on the
 *  sealed stores are unreadable until tryUnlockVault/adoptUnlockedKey succeeds. */
export async function lockVault(): Promise<void> {
  for (const [id, entry] of keyCache) {
    if (entry.wrapped) keyCache.delete(id)
  }
  if (await vaultLocked()) armGate()
  else lockedNow = false
}

/**
 * Park a plain copy of the unwrapped active key so a reload inside a skip
 * window can open the vault without the PIN. The wrapped record stays the
 * authority — this row is deleted the moment the window ends or the user
 * locks. A stolen profile during the window can read secrets; that is the
 * trade-off "don't ask again for a week" names.
 */
export async function persistSessionUnlock(): Promise<void> {
  const meta = await getVaultMeta()
  const entry = keyCache.get(meta.activeKeyId)
  if (!entry) return
  const database = await keyDb()
  await database.put(KEY_STORE, { kind: 'plain', key: entry.key } satisfies PlainKeyRecord, SESSION_UNLOCK_ID)
}

export async function clearSessionUnlock(): Promise<void> {
  try {
    const database = await keyDb()
    await database.delete(KEY_STORE, SESSION_UNLOCK_ID)
  } catch {
    /* a missing keyring is already a cleared session */
  }
}

/** Load the session-unlock row into the active-key cache when the skip window
 *  is still live. Returns true iff this tab is now unlocked from that row. */
export async function adoptSessionUnlockIfValid(skipUntil: number | null | undefined): Promise<boolean> {
  if (!skipUntil || skipUntil <= Date.now()) {
    await clearSessionUnlock()
    return false
  }
  const rec = await readKeyRecord(SESSION_UNLOCK_ID)
  if (!rec || rec.kind !== 'plain') return false
  const meta = await getVaultMeta()
  keyCache.set(meta.activeKeyId, { key: rec.key, wrapped: true })
  releaseGate()
  return true
}

/** Arm the gate at boot when the persisted registry says the active key is
 *  wrapped — reads issued before the PIN is typed must queue, not fail.
 *  A live skip window with a session-unlock row is treated as already open. */
export async function armVaultGateIfLocked(): Promise<boolean> {
  const meta = await getVaultMeta().catch(() => null)
  if (meta?.lock && (await adoptSessionUnlockIfValid(meta.lock.skipUntil))) return false
  const locked = await vaultLocked()
  if (locked) armGate()
  else releaseGate()
  return locked
}

/** Adopt an unlocked key another tab shared over BroadcastChannel (CryptoKey
 *  structured-clones). Releases the gate when it completes the active key. */
export async function adoptUnlockedKey(id: string, key: CryptoKey): Promise<void> {
  keyCache.set(id, { key, wrapped: true })
  const meta = await getVaultMeta().catch(() => null)
  if (meta?.activeKeyId === id) releaseGate()
}

/** The unlocked active key (for sharing with a locked sibling tab), or null. */
export async function grabUnlockedActiveKey(): Promise<{ id: string; key: CryptoKey } | null> {
  const meta = await getVaultMeta().catch(() => null)
  if (!meta) return null
  const entry = keyCache.get(meta.activeKeyId)
  return entry?.wrapped ? { id: meta.activeKeyId, key: entry.key } : null
}

/** Every key id currently in the registry (rotation cleanup reads this). */
export async function listVaultKeyIds(): Promise<string[]> {
  const database = await keyDb()
  return (await database.getAllKeys(KEY_STORE))
    .map(String)
    .filter((id) => id !== META_ID && id !== SESSION_UNLOCK_ID)
}

/** Delete retired key records after a completed rotation sweep. */
export async function deleteVaultKeys(ids: string[]): Promise<void> {
  const database = await keyDb()
  const tx = database.transaction(KEY_STORE, 'readwrite')
  for (const id of ids) {
    if (id === META_ID || id === SESSION_UNLOCK_ID) continue
    await tx.store.delete(id)
    keyCache.delete(id)
  }
  await tx.done
}

/** Test hook: reset per-tab caches (the suite swaps the IndexedDB factory per
 *  test) and optionally cheapen the KDF so unlock tests don't burn CPU. */
export function __resetDeviceVaultForTests(iters?: number): void {
  dbPromise = null
  metaPromise = null
  keyCache.clear()
  releaseGate()
  pbkdf2Iters = iters ?? PBKDF2_ITERS
}
