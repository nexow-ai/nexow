// Storage writes that surface failure instead of silently dropping user data.
//
// localStorage.setItem throws QuotaExceededError when the origin's budget (~5MB)
// is exceeded, and in some privacy modes it throws on every write. Swallowing
// that silently means the dashboard layout / preference just stops persisting
// with no signal. These wrappers keep the graceful fallback (never throw to the
// caller) but make the failure observable via console.warn and a boolean result.

/** Write to localStorage; returns false (and warns) if the write failed. */
export function safeLocalSet(key: string, value: string): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(key, value)
    return true
  } catch (err) {
    const quota = err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22)
    console.warn(
      `[nexow] localStorage write failed for "${key}" — data not persisted` +
        (quota ? ' (storage quota exceeded).' : ' (storage unavailable).'),
      err
    )
    return false
  }
}
