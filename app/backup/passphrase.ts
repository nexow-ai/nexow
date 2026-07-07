// Passphrase encryption for the SECRET-bearing parts of a local backup file.
//
// The at-rest device key (deviceVault) is non-exportable and device-bound, so a
// backup that must be portable can't lean on it — export decrypts to plaintext at
// the store boundary. This module re-protects that plaintext with a key the user
// carries in their head: PBKDF2(passphrase) -> AES-GCM. It's applied at the
// file-writing boundary (SettingsBackup.vue), mirroring how app/sync/credentials.ts
// seals the SAME payload into the server vault for the cloud path — a backup file
// gets a passphrase, a cloud snapshot gets the vault; neither ever carries a
// plaintext key.
//
// Only { connections, secrets } are encrypted; the rest of the bundle (widgets,
// layout, prefs) is not sensitive and stays readable so a file is still obviously a
// Nexow backup. A wrong passphrase surfaces as a GCM auth-tag failure on open.

import type { BackupBundle } from '~/backup'
import type { Connection } from '~/connections/connectionTypes'

/** OWASP's 2023 floor for PBKDF2-HMAC-SHA256. Stored in the envelope so a future
 *  bump stays backward-compatible with files sealed at the old count. */
const PBKDF2_ITERATIONS = 210_000
const SALT_BYTES = 16
const IV_BYTES = 12

/** The encrypted secrets envelope embedded in a passphrase-protected bundle. */
export interface EncryptedSecrets {
  v: 1
  kdf: 'PBKDF2'
  hash: 'SHA-256'
  iterations: number
  salt: string // base64
  iv: string // base64
  ct: string // base64 ciphertext of JSON.stringify({ connections, secrets })
}

/** Thrown by openBundleWithPassphrase on a GCM auth failure — wrong passphrase or a
 *  corrupt file. Callers map this to a friendly "wrong passphrase" message. */
export const WRONG_PASSPHRASE = 'WRONG_PASSPHRASE'

interface SecretsPayload {
  connections: Connection[]
  secrets: { name: string; value: string }[]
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

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/** True once a parsed bundle carries an encrypted-secrets envelope (so import must
 *  prompt for a passphrase before it can restore). */
export function bundleIsPassphraseSealed(bundle: BackupBundle): boolean {
  return !!bundle.secretsEnc
}

/**
 * Move a bundle's inline { connections, secrets } into a passphrase-encrypted
 * envelope, emptying the plaintext arrays. No-op when the bundle carries no
 * secrets (nothing to protect), so an unchecked "include secrets" export still
 * produces a plain, self-describing file.
 */
export async function sealBundleWithPassphrase(bundle: BackupBundle, passphrase: string): Promise<BackupBundle> {
  const hasSecrets = (bundle.connections?.length ?? 0) > 0 || (bundle.secrets?.length ?? 0) > 0
  if (!bundle.includesSecrets || !hasSecrets) return bundle

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const key = await deriveKey(passphrase, salt, PBKDF2_ITERATIONS)
  const payload: SecretsPayload = { connections: bundle.connections ?? [], secrets: bundle.secrets ?? [] }
  const buf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    new TextEncoder().encode(JSON.stringify(payload)) as BufferSource
  )
  return {
    ...bundle,
    connections: [],
    secrets: [],
    secretsEnc: {
      v: 1,
      kdf: 'PBKDF2',
      hash: 'SHA-256',
      iterations: PBKDF2_ITERATIONS,
      salt: toB64(salt),
      iv: toB64(iv),
      ct: toB64(new Uint8Array(buf))
    }
  }
}

/**
 * Reverse sealBundleWithPassphrase: decrypt the envelope back into inline
 * { connections, secrets } so importBundle can restore them. Throws WRONG_PASSPHRASE
 * on a GCM auth failure. No-op (returns the bundle unchanged) when there's no
 * envelope.
 */
export async function openBundleWithPassphrase(bundle: BackupBundle, passphrase: string): Promise<BackupBundle> {
  const enc = bundle.secretsEnc
  if (!enc) return bundle
  const key = await deriveKey(passphrase, fromB64(enc.salt), enc.iterations)
  let payload: Partial<SecretsPayload>
  try {
    const buf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(enc.iv) as BufferSource },
      key,
      fromB64(enc.ct) as BufferSource
    )
    payload = JSON.parse(new TextDecoder().decode(buf)) as Partial<SecretsPayload>
  } catch {
    throw new Error(WRONG_PASSPHRASE)
  }
  return {
    ...bundle,
    includesSecrets: true,
    connections: Array.isArray(payload.connections) ? payload.connections : [],
    secrets: Array.isArray(payload.secrets) ? payload.secrets : [],
    secretsEnc: undefined
  }
}
