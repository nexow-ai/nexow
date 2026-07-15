// LEGACY cloud-vault credential opening — read-only remnant.
//
// The old snapshot sync sealed {connections, secrets} into a server-side vault row
// and shipped only an opaque `credentialRef` in the uploaded bundle. Pushing (and
// therefore sealing) is retired with the snapshot machinery; what survives is the
// READ half, which the one-time legacy migration (app/sync/migrateLegacy.ts) uses
// to splice a migrated snapshot's credentials back in before they move to the new
// per-secret vault (user_secrets).

import type { BackupBundle } from '~/backup'
import type { Connection } from '~/connections/connectionTypes'

/** The plaintext credential payload one legacy vault row decrypts to. */
interface CredentialPayload {
  connections: Connection[]
  secrets: { name: string; value: string }[]
}

/**
 * Restore inline credentials from the legacy vault for a fetched snapshot.
 *
 * - No ref (secrets weren't synced) → unchanged.
 * - Ref present → fetch + decrypt server-side and splice the payload back in.
 *
 * On ANY failure (row pruned by a race, key rotated, offline) this does NOT abort:
 * it returns the bundle with `includesSecrets:false` and empty credentials so
 * importBundle LEAVES the device's existing local credentials untouched (rather
 * than clearing them). The rest of the snapshot still migrates.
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
