// Client for the cloud-mode encrypted secrets vault (/api/vault/*, table
// user_secrets). Connector credentials and the BYOK Anthropic key live there in
// cloud mode — encrypted server-side (secretBox / NUXT_SECRETS_KEY), readable from
// any of the account's devices, plaintext only in the owner's browser memory.
//
// Names: 'connection:<connectionId>' carries the JSON-encoded credentials map of one
// connection; 'anthropic' carries the BYOK key. Failures THROW — callers decide
// whether a missing vault aborts (privacy-mode moves must not destroy the only
// copy) or degrades (a widget poll just skips a beat).

export interface VaultSecret {
  name: string
  value: string
}

export async function setVaultSecret(name: string, value: string): Promise<void> {
  await $fetch('/api/vault/set', { method: 'POST', body: { name, value } })
}

export async function setVaultSecrets(secrets: VaultSecret[]): Promise<void> {
  for (const s of secrets) await setVaultSecret(s.name, s.value)
}

/** Every vault secret, decrypted. `undecryptable` lists rows a key rotation
 *  orphaned — surface them for re-entry, never treat them as absent silently. */
export async function listVaultSecrets(): Promise<{ secrets: VaultSecret[]; undecryptable: string[] }> {
  const res = await $fetch<{ secrets: VaultSecret[]; undecryptable?: string[] }>('/api/vault/list')
  return { secrets: res.secrets ?? [], undecryptable: res.undecryptable ?? [] }
}

export async function deleteVaultSecrets(names: string[]): Promise<void> {
  if (!names.length) return
  await $fetch('/api/vault/delete', { method: 'POST', body: { names } })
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
