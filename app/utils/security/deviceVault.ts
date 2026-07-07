// Encrypt-at-rest for the two client-side secret stores: the BYOK Anthropic key
// (settingsDb) and connector credentials (connectionDb). Values are sealed with a
// per-device AES-GCM key generated in-browser and persisted as a NON-EXTRACTABLE
// CryptoKey — script can ask it to encrypt/decrypt, but WebCrypto never lets the
// raw bytes back out, so the key can't be lifted off disk or exfiltrated even by
// code running in this origin.
//
// What this DOES buy: no plaintext keys sitting in IndexedDB / DevTools / an
// offline copy of the browser profile, and key material that can't be copied out.
// What it does NOT buy: protection against ACTIVE code running in this origin
// (XSS) — it can just call openSecret() the same way the app does. That is a CSP /
// dependency / input-sanitisation problem, not an at-rest one. This mirrors, on the
// client, what server/utils/secretBox.ts does for the server-side vault.
//
// The key is device-bound and non-exportable, so a sealed value is meaningless on
// any other device. Anything that must travel (a backup file, a cloud-sync
// snapshot) is DECRYPTED at the store boundary (export*/import*) and re-protected
// by the transport layer — a user passphrase for a local backup, or the server
// vault for cloud sync. Nothing outside the store modules ever holds a SealedValue.

import { openDB, type IDBPDatabase } from 'idb'

const KEY_DB = 'nexow-keyring'
const KEY_STORE = 'keys'
const KEY_ID = 'device-aesgcm-v1'
const ALGO = 'AES-GCM'
const IV_BYTES = 12

/** A sealed secret. `_nxsealed` tags the envelope so a store can tell it apart from
 *  a legacy plaintext value written before at-rest encryption existed. */
export interface SealedValue {
  _nxsealed: 1
  /** base64 ciphertext (includes the GCM auth tag). */
  ct: string
  /** base64 96-bit IV, freshly random per seal. */
  iv: string
}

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

let keyPromise: Promise<CryptoKey> | null = null

function keyDb(): Promise<IDBPDatabase> {
  return openDB(KEY_DB, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(KEY_STORE)) database.createObjectStore(KEY_STORE)
    }
  })
}

/**
 * The per-device key: load the persisted one, or generate + store a fresh
 * non-extractable key on first use. Cached per tab. The generate branch re-checks
 * inside the write transaction so a first-run race between two tabs can't leave one
 * tab encrypting under a key the other already replaced — whoever persisted first
 * wins and both adopt it.
 */
function deviceKey(): Promise<CryptoKey> {
  if (!import.meta.client) return Promise.reject(new Error('deviceVault is client-only'))
  if (!keyPromise) {
    keyPromise = (async () => {
      const database = await keyDb()
      const existing = (await database.get(KEY_STORE, KEY_ID)) as CryptoKey | undefined
      if (existing) return existing
      const key = await crypto.subtle.generateKey({ name: ALGO, length: 256 }, false, ['encrypt', 'decrypt'])
      const tx = database.transaction(KEY_STORE, 'readwrite')
      const raced = (await tx.store.get(KEY_ID)) as CryptoKey | undefined
      if (raced) {
        await tx.done
        return raced
      }
      await tx.store.put(key, KEY_ID)
      await tx.done
      return key
    })().catch((err) => {
      keyPromise = null
      throw err
    })
  }
  return keyPromise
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

/** Encrypt a plaintext string under the device key. Fresh random IV each call. */
export async function sealSecret(plaintext: string): Promise<SealedValue> {
  const key = await deviceKey()
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = new TextEncoder().encode(plaintext)
  const buf = await crypto.subtle.encrypt({ name: ALGO, iv: iv as BufferSource }, key, data as BufferSource)
  return { _nxsealed: 1, ct: toB64(new Uint8Array(buf)), iv: toB64(iv) }
}

/** Decrypt what sealSecret produced. Throws on a GCM auth-tag mismatch (tampered
 *  ciphertext, or a value sealed by a different device's key) — callers treat that
 *  as an unusable/absent secret rather than crashing. */
export async function openSecret(v: SealedValue): Promise<string> {
  const key = await deviceKey()
  const buf = await crypto.subtle.decrypt(
    { name: ALGO, iv: fromB64(v.iv) as BufferSource },
    key,
    fromB64(v.ct) as BufferSource
  )
  return new TextDecoder().decode(buf)
}
