// Storage writes that surface failure instead of silently dropping user data.
//
// localStorage.setItem throws QuotaExceededError when the origin's budget (~5MB)
// is exceeded, and in some privacy modes it throws on every write. IndexedDB
// put() rejects under the same quota pressure. Swallowing either silently means
// the dashboard layout / generated widget / BYOK key just stops persisting with
// no signal. These wrappers keep the graceful fallback (never throw to the
// caller) but make the failure observable via console + a user-facing toast.

import { notify } from '~/utils/notify'

function isQuota(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22)
}

/** Surface a failed write to the console + the notification channel. */
export function surfaceStorageError(context: string, err: unknown): void {
  const quota = isQuota(err)
  console.error(`[nexow] ${context} failed — data not persisted`, err)
  notify({
    level: 'error',
    source: 'storage',
    title: `Couldn't save ${context}`,
    description: quota
      ? 'Browser storage is full. Export a backup from Settings and free up space, or recent changes may be lost.'
      : 'Browser storage is unavailable, so changes may not persist.'
  })
}

/** Write to localStorage; returns false (and surfaces) if the write failed. */
export function safeLocalSet(key: string, value: string): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(key, value)
    return true
  } catch (err) {
    surfaceStorageError('your dashboard layout', err)
    return false
  }
}

/**
 * Await an IndexedDB write and surface (don't swallow) any failure. Returns true
 * on success, false on failure — so fire-and-forget callers (`void safeIdbWrite(...)`)
 * no longer turn a quota rejection into an unhandled promise rejection, and
 * awaiting callers can branch on the result.
 */
export async function safeIdbWrite(write: Promise<unknown>, context: string): Promise<boolean> {
  try {
    await write
    return true
  } catch (err) {
    surfaceStorageError(context, err)
    return false
  }
}
