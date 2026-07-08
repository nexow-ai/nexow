// Cloud-sync credential sealing — the client half of the encrypted-vault model.
//
// A cloud snapshot must NOT carry plaintext API keys / connector credentials (the old
// behaviour put them straight into the `sync` bucket blob). Instead, on push we send
// the credential payload to the server vault (server/api/sync/credentials/seal), which
// stores AES-GCM ciphertext and returns an opaque `credentialRef`; the uploaded
// snapshot carries only that ref. On pull we exchange the ref back for the payload
// (…/open, decrypted server-side) and splice it into the bundle before import.
//
// This is applied at the transport boundary (app/composables/account/useSync.ts),
// NOT in exportBundle/importBundle — a LOCAL backup file stays self-contained with
// inline (opt-in) credentials, because there's no server to seal against and the file
// must be portable. Only the cloud path is vaulted.
//
// The bundle CHECKSUM is always computed on the UNSEALED bundle (buildSnapshot), so a
// fresh ref per push never makes unchanged state look dirty.

import type { BackupBundle } from '~/backup'
import type { Connection } from '~/connections/connectionTypes'

/** The plaintext credential payload that gets encrypted into one vault row. */
interface CredentialPayload {
  connections: Connection[]
  secrets: { name: string; value: string }[]
}

function hasInlineSecrets(bundle: BackupBundle): boolean {
  return (bundle.connections?.length ?? 0) > 0 || (bundle.secrets?.length ?? 0) > 0
}

/**
 * Replace a snapshot's inline credentials with a vault reference before upload.
 *
 * - Secrets disabled, or nothing to seal → returns the bundle with empty credentials
 *   and no ref (unchanged for the no-secrets case).
 * - Otherwise seals {connections, secrets} into the vault and returns a bundle whose
 *   `connections`/`secrets` are emptied and `credentialRef` is set.
 *
 * Throws if the vault is unreachable/misconfigured: credential sync was explicitly
 * requested, so a push that can't seal must surface as a sync error rather than
 * silently uploading nothing (or, worse, plaintext).
 */
export async function sealForCloud(bundle: BackupBundle): Promise<BackupBundle> {
  if (!bundle.includesSecrets || !hasInlineSecrets(bundle)) {
    return { ...bundle, connections: [], secrets: [], credentialRef: undefined }
  }
  const payload: CredentialPayload = {
    connections: bundle.connections ?? [],
    secrets: bundle.secrets ?? []
  }
  const { ref } = await $fetch<{ ref: string }>('/api/sync/credentials/seal', {
    method: 'POST',
    body: { payload }
  })
  return { ...bundle, connections: [], secrets: [], credentialRef: ref }
}

/**
 * Restore inline credentials from the vault for a pulled snapshot before it's imported.
 *
 * - No ref (secrets weren't synced) → unchanged.
 * - Ref present → fetch + decrypt server-side and splice the payload back in.
 *
 * On ANY failure (row pruned by a race, key rotated, offline) this does NOT abort the
 * pull: it returns the bundle with `includesSecrets:false` and empty credentials so
 * importBundle LEAVES the device's existing local credentials untouched (rather than
 * clearing them). The rest of the snapshot still restores; the user keeps whatever
 * credentials they already had.
 */
export async function openFromCloud(bundle: BackupBundle): Promise<BackupBundle> {
  if (!bundle.credentialRef) return bundle
  try {
    const { payload } = await $fetch<{ payload: CredentialPayload }>('/api/sync/credentials/open', {
      method: 'POST',
      body: { ref: bundle.credentialRef }
    })
    return {
      ...bundle,
      connections: Array.isArray(payload?.connections) ? payload.connections : [],
      secrets: Array.isArray(payload?.secrets) ? payload.secrets : [],
      credentialRef: undefined
    }
  } catch (e) {
    console.warn('[nexow] could not restore synced credentials from the vault', e)
    return { ...bundle, includesSecrets: false, connections: [], secrets: [], credentialRef: undefined }
  }
}
