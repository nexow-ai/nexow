// The tab's in-memory plaintext view of the cloud vault (/api/vault/*, table
// user_secrets): connection credentials ('connection:<id>') and the BYOK Anthropic
// key ('anthropic'). In cloud mode connectionDb + settingsDb read/write secrets
// through here instead of IndexedDB.
//
// Shape: one lazy hydration per session (listVaultSecrets → `_server`), plus an
// overlay of this session's CONFIRMED writes (`_overlay` — entries land only after
// the server call succeeded, so memory never holds a secret the vault lost).
// Hydration replacing `_server` can therefore never clobber a local write, and a
// mid-flight reset (account switch / logout) discards the stale fetch via the
// generation counter instead of repopulating the next account's cache.
//
// Failure policy mirrors vault.ts: mutations THROW (a save must fail loudly, not
// keep plaintext only in memory); hydration throws too and callers choose —
// listing degrades to metadata-without-credentials, exports/mode-moves abort.

import { listVaultSecrets, setVaultSecret, deleteVaultSecrets } from '~/sync/vault'
import { notify } from '~/utils/notify'

/** Server truth as of the last completed hydration; null until hydrated. */
let _server: Map<string, string> | null = null
/** Session-local confirmed writes; null marks a confirmed delete. */
const _overlay = new Map<string, string | null>()
let _hydration: Promise<void> | null = null
/** Bumped by resetVaultSecretsCache(); in-flight work from an older generation
 *  discards its result instead of applying it. */
let _gen = 0

/**
 * Hydrate the cache from the vault, once per session (per reset). Concurrent
 * callers share one request; a failed attempt clears the latch so a later call
 * retries. Throws on failure — callers decide degrade vs abort.
 */
export async function hydrateVaultCache(): Promise<void> {
  // Loop: a reset landing while our fetch was in flight discards that result
  // (generation mismatch) — re-fetch under the new generation rather than
  // returning with an empty cache (the account-switch double-reload case).
  for (;;) {
    if (_server) return
    if (!_hydration) {
      const gen = _gen
      const p = listVaultSecrets()
        .then(({ secrets, undecryptable }) => {
          if (gen !== _gen) return
          if (undecryptable.length) {
            // A server key rotation orphaned these rows — surface for re-entry,
            // never treat them as silently absent.
            console.warn(
              '[nexow] some vault secrets could not be decrypted — re-enter them:',
              undecryptable.join(', ')
            )
          }
          _server = new Map(secrets.map((s) => [s.name, s.value]))
        })
        .finally(() => {
          if (_hydration === p) _hydration = null
        })
      _hydration = p
    }
    await _hydration
  }
}

/** True once a hydration has completed for the current generation. */
export function vaultCacheHydrated(): boolean {
  return _server !== null
}

/** The cached plaintext for a secret name, or undefined when absent / not yet
 *  hydrated. Synchronous — callers wanting freshness hydrate first. */
export function vaultCachePeek(name: string): string | undefined {
  if (_overlay.has(name)) return _overlay.get(name) ?? undefined
  return _server?.get(name)
}

/** Every cached secret (server truth + session writes, deletes applied). */
export function vaultCacheEntries(): [string, string][] {
  const merged = new Map(_server ?? [])
  for (const [name, value] of _overlay) {
    if (value == null) merged.delete(name)
    else merged.set(name, value)
  }
  return [...merged]
}

/** Write a secret to the vault, then mirror it into the cache. Throws when the
 *  vault write failed — the caller must abort its save, not proceed memory-only. */
export async function vaultCacheSet(name: string, value: string): Promise<void> {
  const gen = _gen
  await setVaultSecret(name, value)
  if (gen === _gen) _overlay.set(name, value)
}

/** Delete secrets from the vault, then from the cache. Throws on failure so a
 *  caller's delete flow aborts instead of orphaning ciphertext in the cloud. */
export async function vaultCacheDelete(names: string[]): Promise<void> {
  if (!names.length) return
  const gen = _gen
  await deleteVaultSecrets(names)
  if (gen === _gen) for (const name of names) _overlay.set(name, null)
}

/** Drop everything and force the next read to re-fetch — account switches call
 *  this (via resetConnectionSecretsCache / useApiKey.reloadFromStorage) so a new
 *  account never sees the previous one's secrets. */
export function resetVaultSecretsCache(): void {
  _gen++
  _server = null
  _hydration = null
  _overlay.clear()
}

/** Loud failure surface for vault mutations (tone mirrors surfaceStorageError,
 *  copy adjusted: this is a network/auth failure, not browser storage). */
export function surfaceVaultError(action: string, err: unknown): void {
  console.error(`[nexow] could not ${action} — cloud vault request failed`, err)
  notify({
    level: 'error',
    title: `Couldn't ${action}`,
    description: 'The encrypted vault could not be reached, so the change was not applied. Check your connection and try again.'
  })
}

/** Test hook: reset module state between cases. */
export function __resetVaultCache(): void {
  resetVaultSecretsCache()
}
