// Client for the cloud-mode encrypted secrets vault (/api/vault/*, table
// user_secrets). Connector credentials and the BYOK Anthropic key live there in
// cloud mode — encrypted server-side (secretBox / NUXT_SECRETS_KEY), readable from
// any of the account's devices, plaintext only in the owner's browser memory.
//
// Names: 'connection:<connectionId>' carries the JSON-encoded credentials map of one
// connection; 'anthropic' carries the BYOK key. Failures THROW — callers decide
// whether a missing vault aborts (privacy-mode moves must not destroy the only
// copy) or degrades (a widget poll just skips a beat).
//
// APP LOCK: these secrets are gated by the SERVER under the session cookie, not by
// the device key, so nothing about being locked would otherwise stop a fetch. The
// refusal therefore lives on listVaultSecrets — the one door every plaintext read
// comes through — rather than on each caller, because the callers that matter are
// realtime appliers nobody remembers to guard. See docs/app-lock.md.

import { isVaultLockedSync, VaultLockedError } from '~/utils/security/deviceVault'

export interface VaultSecret {
  name: string
  value: string
}

export async function setVaultSecret(name: string, value: string): Promise<void> {
  await $fetch<unknown>('/api/vault/set', { method: 'POST', body: { name, value } })
}

export async function setVaultSecrets(secrets: VaultSecret[]): Promise<void> {
  for (const s of secrets) await setVaultSecret(s.name, s.value)
}

/** What a vault listing reports about rows it could NOT decrypt. */
export interface VaultListing {
  secrets: VaultSecret[]
  /** Names of rows a key rotation — or a deployment holding different key material
   *  — orphaned. Surface for re-entry, never treat as absent silently. */
  undecryptable: string[]
  /** The key THIS deployment is configured with (see server secretBox.keyFingerprint).
   *  Not a secret: it says which key, never what it is. */
  keyFingerprint: string
  /** The keys that actually WROTE the undecryptable rows. Different from
   *  `keyFingerprint` ⇒ an environment misconfiguration, not a corrupt row. */
  undecryptableFingerprints: string[]
}

/** Every vault secret, decrypted, plus the diagnosis for any row that wasn't.
 *
 *  Throws VaultLockedError while App Lock holds the device, so a locked tab can
 *  never re-acquire the plaintext its lock just dropped. Refuses rather than
 *  awaiting the unlock gate: boot and the realtime appliers both read through
 *  here, and blocking would hang the app behind its own keypad. */
export async function listVaultSecrets(): Promise<VaultListing> {
  if (isVaultLockedSync()) throw new VaultLockedError()
  const res = await $fetch<Partial<VaultListing>>('/api/vault/list')
  return {
    secrets: res.secrets ?? [],
    undecryptable: res.undecryptable ?? [],
    keyFingerprint: res.keyFingerprint ?? '',
    undecryptableFingerprints: res.undecryptableFingerprints ?? []
  }
}

export async function deleteVaultSecrets(names: string[]): Promise<void> {
  if (!names.length) return
  await $fetch<unknown>('/api/vault/delete', { method: 'POST', body: { names } })
}

/** The credentials map of one connection, or null when the vault has none. */
export function connectionSecretName(connectionId: string): string {
  return `connection:${connectionId}`
}

export function parseConnectionCredentials(value: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>
    }
  } catch {
    /* fall through */
  }
  return null
}
