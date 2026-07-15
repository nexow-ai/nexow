// The storage-mode switch: 'cloud' (default product mode — Supabase per-entity rows,
// no IndexedDB) vs 'local' (privacy mode — the original IndexedDB/localStorage stack,
// nothing in the cloud).
//
// The authoritative value lives on the signed-in profile (profiles.storage_mode) and
// is applied here by the boot/auth flow BEFORE any store hydrates. The pre-auth
// default is 'local' so plain unit tests (which exercise the IndexedDB stores
// directly, with no Supabase session) keep working against fake-indexeddb — the boot
// plugin always resolves the real mode from the profile before the app mounts.
//
// Plain module (no Nuxt context): store modules (widgets/db, connectionDb, …) branch
// on isCloudMode() at call time, outside component setup.

import { ref, type Ref } from 'vue'

export type StorageMode = 'cloud' | 'local'

const _mode: Ref<StorageMode> = ref('local')

/** The active storage mode. Reactive — UI (Account → Privacy) watches it. */
export function storageModeRef(): Ref<StorageMode> {
  return _mode
}

export function storageMode(): StorageMode {
  return _mode.value
}

/** True when the cloud driver (in-memory cache + Supabase rows) is active. */
export function isCloudMode(): boolean {
  return _mode.value === 'cloud'
}

/** Set by the boot/auth flow (from profiles.storage_mode) and by the privacy-mode
 *  activation/deactivation flows after a completed data move. Never call mid-write —
 *  callers must flush/settle pending persistence first. */
export function setStorageMode(mode: StorageMode): void {
  _mode.value = mode
}
