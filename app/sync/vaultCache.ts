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
// CROSS-DEVICE FRESHNESS: hydration is once-per-session, so a key another device
// saved would otherwise never reach this tab. `user_secrets` carries no realtime
// feed of its own (ciphertext rows written service-role-only), so every mutation
// here also bumps a marker doc in user_docs — the collection that IS live — and the
// receiving tab answers with refreshVaultCache(). See META_VAULT_REV_DOC_ID.
//
// Failure policy mirrors vault.ts: mutations THROW (a save must fail loudly, not
// keep plaintext only in memory); hydration throws too and callers choose —
// listing degrades to metadata-without-credentials, exports/mode-moves abort.

import { listVaultSecrets, setVaultSecret, deleteVaultSecrets } from '~/sync/vault'
import { META_VAULT_REV_DOC_ID } from '~/sync/docTypes'
import { cacheGet } from '~/sync/cache'
import { enqueueDoc, originId } from '~/sync/outbox'
import { onWake } from '~/sync/wake'
import { notify } from '~/utils/notify'
import { isVaultLockedSync } from '~/utils/security/deviceVault'

/** Server truth as of the last completed hydration; null until hydrated. */
let _server: Map<string, string> | null = null
/** Session-local confirmed writes; null marks a confirmed delete. */
const _overlay = new Map<string, string | null>()
let _hydration: Promise<void> | null = null
/** In-flight refreshVaultCache(), so a burst of remote markers costs one request. */
let _refresh: Promise<void> | null = null
/**
 * When the in-flight fetch was ISSUED (ms). The single-flight join is only sound for
 * callers whose need PREDATES the request on the wire.
 *
 * The bug this closes: a refresh (or the lazy first hydration) issued at T is joined
 * by a marker-driven refresh at T+50 announcing a write another device committed at
 * T+30. The joined response was assembled server-side BEFORE that write existed, so
 * the peer's brand-new credential is simply absent — and since the applier's reload
 * runs off that stale snapshot, the connection lands as `credentialsUnavailable` and
 * stays that way (nothing re-fires; the marker has been consumed). That is exactly
 * "I added the key on my phone and the desktop never got it".
 *
 * So a caller that arrives after the request was issued CHAINS a fresh fetch instead
 * of joining. Bursts still coalesce — several markers arriving together all queue
 * behind the same follow-up — but a request can never answer for a write that
 * happened after it left.
 */
let _inFlightSince = 0
/** Bumped by resetVaultSecretsCache(); in-flight work from an older generation
 *  discards its result instead of applying it. */
let _gen = 0

/** The user_docs marker announcing a vault mutation. Bookkeeping only. */
interface VaultRevDoc {
  rev?: number
  by?: string
}

/** Names the server could not decrypt at the last hydration/refresh. Read by the
 *  connections UI to explain WHY a connection has no usable key. */
let _undecryptable: string[] = []
/** This deployment's vault-key fingerprint, and the fingerprints that wrote the
 *  rows it can't read. Equal ⇒ genuinely corrupt rows; different ⇒ the deployment
 *  is configured with the wrong key material. */
let _keyFingerprint = ''
let _undecryptableFingerprints: string[] = []

/** Secret names the vault holds but this deployment cannot decrypt. */
export function vaultUndecryptableNames(): string[] {
  return _undecryptable
}

/** The last listing's key diagnosis — see /api/vault/health for the same answer
 *  on demand. */
export function vaultKeyDiagnosis(): { keyFingerprint: string; undecryptableFingerprints: string[]; mismatch: boolean } {
  return {
    keyFingerprint: _keyFingerprint,
    undecryptableFingerprints: _undecryptableFingerprints,
    // A bad row stamped with a DIFFERENT key is an environment misconfiguration,
    // not corruption — the one distinction that changes who fixes it and how.
    mismatch: _undecryptableFingerprints.some((f) => f && f !== _keyFingerprint)
  }
}

function warnUndecryptable(names: string[], keyFingerprint = '', wroteWith: string[] = []): void {
  _undecryptable = names
  _keyFingerprint = keyFingerprint
  _undecryptableFingerprints = wroteWith
  if (!names.length) return
  // A key rotation — or a deployment whose NUXT_SECRETS_KEY differs from the one
  // that wrote the row — orphaned these. Console alone proved far too quiet: the
  // affected connections stay listed and every call they make comes back as a
  // venue-shaped 400, so the user blames the venue. Say it out loud, once.
  const { mismatch } = vaultKeyDiagnosis()
  console.warn(
    '[nexow] some vault secrets could not be decrypted — re-enter them:',
    names.join(', '),
    mismatch
      ? `(written with key ${wroteWith.join('/')}, this deployment has ${keyFingerprint || 'none'})`
      : ''
  )
  notify({
    level: 'error',
    title: 'Some saved credentials could not be read',
    description:
      `${names.length} stored secret${names.length === 1 ? '' : 's'} could not be decrypted on this deployment. `
      + (mismatch
        // Name the cause: this is an operator fix (align NUXT_SECRETS_KEY), and
        // re-entering the key here would only break the OTHER environment.
        ? `They were encrypted with a different server key (${wroteWith.join(', ')}; this deployment uses ${keyFingerprint || 'none'}). `
          + 'Re-enter the key to use them here — or align NUXT_SECRETS_KEY across deployments to fix it everywhere.'
        : 'The connections are still listed but cannot reach their venue — open Connections and re-enter the key.'),
    duration: 0
  })
}

/**
 * Tell the account's other devices that the vault moved, by bumping a marker doc on
 * the (live) user_docs feed. Called after a CONFIRMED mutation only — announcing a
 * write that failed would send every other device chasing a change that never landed.
 *
 * `by` is this tab's origin id: two devices racing to the same `rev` would otherwise
 * write byte-identical payloads, and the replicator's no-op guard drops rows whose
 * data is unchanged — the marker would announce nothing. Our own row is echo-
 * suppressed by origin, so the writer never refreshes itself.
 *
 * Exported for the two BULK writers (privacy-mode deactivation, legacy migration).
 * They call setVaultSecrets directly rather than going through vaultCacheSet, so
 * nothing would otherwise tell the account's other devices that dozens of
 * credentials just appeared.
 */
export function announceVaultChange(): void {
  const prev = cacheGet<VaultRevDoc>('meta', META_VAULT_REV_DOC_ID)
  const rev = (typeof prev?.rev === 'number' ? prev.rev : 0) + 1
  enqueueDoc('meta', META_VAULT_REV_DOC_ID, { rev, by: originId() })
}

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
      _inFlightSince = Date.now()
      const p = listVaultSecrets()
        .then(({ secrets, undecryptable, keyFingerprint, undecryptableFingerprints }) => {
          if (gen !== _gen) return
          warnUndecryptable(undecryptable, keyFingerprint, undecryptableFingerprints)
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

/**
 * Re-fetch server truth into an ALREADY-hydrated cache — the answer to "another
 * device changed a secret". Deliberately not resetVaultSecretsCache() + hydrate:
 * that empties the map for the whole round trip, and any read landing in that window
 * (a widget poll, a connection listing) sees credentials that look DELETED rather
 * than merely stale. Here reads keep being served from the current map until the
 * replacement is in hand.
 *
 * Overlay entries confirmed BEFORE the request went out are dropped afterwards (the
 * response necessarily contains them); a write confirmed mid-flight keeps its overlay
 * entry, so a refresh racing a save can never lose the save. Throws on failure —
 * callers warn and keep the stale-but-working cache.
 */
export async function refreshVaultCache(): Promise<void> {
  const requestedAt = Date.now()
  // Nothing cached yet: a first hydration IS the refresh — but only if it was issued
  // after this caller's need arose. A hydration already on the wire cannot answer for
  // a write announced after it left (see _inFlightSince), so wait for it and then
  // refresh on top rather than adopting its pre-write snapshot as the answer.
  if (!_server) {
    const staleHydration = !!_hydration && _inFlightSince <= requestedAt
    await hydrateVaultCache()
    if (!staleHydration) return
  }
  // Join only a request that was issued at/after this caller arrived; otherwise chain
  // a fresh one behind it. Bursts still coalesce — everything arriving during the
  // follow-up joins that follow-up.
  if (_refresh && _inFlightSince >= requestedAt) return _refresh
  const chained = _refresh
  const gen = _gen
  const settled = new Set(_overlay.keys())
  const p = (async () => {
    // Serialize behind an older request rather than racing it: two overlapping
    // listings could otherwise land out of order and install the older map.
    if (chained) await chained.catch(() => {})
    if (gen !== _gen) return
    _inFlightSince = Date.now()
    const { secrets, undecryptable, keyFingerprint, undecryptableFingerprints } = await listVaultSecrets()
    if (gen !== _gen) return
    warnUndecryptable(undecryptable, keyFingerprint, undecryptableFingerprints)
    _server = new Map(secrets.map((s) => [s.name, s.value]))
    for (const name of settled) _overlay.delete(name)
  })()
    .finally(() => {
      if (_refresh === p) _refresh = null
    })
  _refresh = p
  return p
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

/** Write a secret to the vault, then mirror it into the cache and announce the
 *  change to the account's other devices. Throws when the vault write failed — the
 *  caller must abort its save, not proceed memory-only. */
export async function vaultCacheSet(name: string, value: string): Promise<void> {
  const gen = _gen
  await setVaultSecret(name, value)
  if (gen !== _gen) return
  _overlay.set(name, value)
  announceVaultChange()
}

/** Delete secrets from the vault, then from the cache, then announce. Throws on
 *  failure so a caller's delete flow aborts instead of orphaning ciphertext in the
 *  cloud. */
export async function vaultCacheDelete(names: string[]): Promise<void> {
  if (!names.length) return
  const gen = _gen
  await deleteVaultSecrets(names)
  if (gen !== _gen) return
  for (const name of names) _overlay.set(name, null)
  announceVaultChange()
}

/** Drop everything and force the next read to re-fetch — account switches call
 *  this (via resetConnectionSecretsCache / useApiKey.reloadFromStorage) so a new
 *  account never sees the previous one's secrets. */
export function resetVaultSecretsCache(): void {
  _gen++
  _server = null
  _hydration = null
  _refresh = null
  _inFlightSince = 0
  _overlay.clear()
  if (_retryTimer) {
    clearTimeout(_retryTimer)
    _retryTimer = null
  }
  _retryAttempt = 0
}

// ---------------------------------------------------------------------------------
// Cross-device vault sync: refresh + reload consumers, with recovery.
//
// The vault used to be the ONE sync surface with no recovery path. A refresh that
// failed was logged and forgotten — and because the marker doc that triggered it had
// already been consumed, nothing would ever ask again. The connection stayed
// `credentialsUnavailable` until a full reload, and the UI's "re-enter your key"
// hint blamed the user for a dropped request.
// ---------------------------------------------------------------------------------

const VAULT_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
let _retryTimer: ReturnType<typeof setTimeout> | null = null
let _retryAttempt = 0
let _consumersReload: (() => Promise<void> | void) | null = null
let _wakeBound = false

/** The Nuxt-context reload of everything that holds plaintext (connections + the
 *  BYOK key). Registered once by the connections applier plugin; the cache itself
 *  stays Nuxt-free. */
export function registerVaultConsumersReload(fn: () => Promise<void> | void): void {
  _consumersReload = fn
  bindVaultWake()
}

/**
 * Bring this tab's vault in line with the server and re-read every consumer.
 *
 * The entry point for "a secret changed somewhere else" (the vault-rev marker), for
 * "a connection doc changed" and for wake. A failed refresh RETRIES with capped
 * backoff instead of being dropped, and consumers are reloaded either way — the
 * metadata half of a remote change (a relabel, a delete) still deserves to land.
 */
export async function syncVaultNow(): Promise<void> {
  // App Lock: listVaultSecrets would refuse anyway, but letting it throw here would
  // arm the backoff retry and have a locked tab poll the vault every 30s forever.
  // Nothing is lost by skipping — unlocking re-reads the vault from scratch (the
  // lock emptied this cache), so a marker missed while locked still lands.
  if (isVaultLockedSync()) return
  try {
    await refreshVaultCache()
    _retryAttempt = 0
    if (_retryTimer) {
      clearTimeout(_retryTimer)
      _retryTimer = null
    }
  } catch (err) {
    // Keep the stale-but-working cache rather than blanking credentials on one
    // flaky request — and make sure somebody asks again.
    console.warn('[nexow] vault refresh failed; will retry', err)
    scheduleVaultRetry()
  }
  try {
    await _consumersReload?.()
  } catch (err) {
    console.warn('[nexow] could not re-read vault consumers', err)
  }
}

function scheduleVaultRetry(): void {
  if (_retryTimer) return
  const delay = VAULT_RETRY_DELAYS_MS[Math.min(_retryAttempt, VAULT_RETRY_DELAYS_MS.length - 1)]!
  _retryAttempt++
  _retryTimer = setTimeout(() => {
    _retryTimer = null
    void syncVaultNow()
  }, delay)
}

/** Re-read the vault when a backgrounded device comes back: markers that arrived
 *  while it slept were delivered to a dead socket, and its own retry timer was
 *  frozen with the tab. Only for a tab that already HAS a vault (signed in, cloud
 *  mode) — hydration stays lazy. */
function bindVaultWake(): void {
  if (_wakeBound) return
  _wakeBound = true
  onWake(() => {
    if (!vaultCacheHydrated()) return
    void syncVaultNow()
  })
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
