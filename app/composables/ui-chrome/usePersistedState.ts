// Persist a useState value to storage on the client. Mirrors the pattern in
// useToolbar / useWorkspaceRail / useHeaderChrome: useState + a per-key init
// guard + load on first call + watch writes back.
//
// The backend is chosen per key by `backingStore`: per-window view keys (open panels,
// panel widths — see windowScope.ts) go to sessionStorage so each window/monitor keeps
// its own; everything else stays in localStorage and syncs.

import { backingStore } from '~/utils/persistence/windowScope'

const initializedKeys = new Set<string>()

/** Vitest-only: drop init guards so each case can re-bind and re-read storage. */
export function __resetPersistedStateBindingsForTests(): void {
  initializedKeys.clear()
}

function bindPersistence<T>(
  key: string,
  state: Ref<T>,
  { serialize, deserialize }: {
    serialize: (v: T) => string
    deserialize: (s: string) => T
  }
) {
  if (import.meta.client && !initializedKeys.has(key)) {
    initializedKeys.add(key)
    const store = backingStore(key)
    try {
      const saved = store?.getItem(key)
      if (saved != null) state.value = deserialize(saved)
    }
    catch {}

    // Detached scope: the first caller may be a REMOUNTING component (e.g. the
    // Explore grid behind a keyed tab transition). Without this, that
    // component's unmount disposes the watcher while initializedKeys still
    // marks the key as bound — and no write ever persists again for the rest
    // of the app's life (found by the headless verify run: tile spans stopped
    // persisting after one tab switch).
    effectScope(true).run(() => {
      watch(state, (v) => {
        try { store?.setItem(key, serialize(v)) }
        catch {}
      })
    })
  }
}

/** Boolean prefs stored as the string 'true' / 'false'. */
export function usePersistedBooleanState(key: string, defaultValue = false) {
  const state = useState<boolean>(key, () => defaultValue)
  bindPersistence(key, state, {
    serialize: (v) => String(v),
    deserialize: (s) => s === 'true'
  })
  return state
}

/** String prefs; null is stored as '' and restored as null. */
export function usePersistedNullableStringState(key: string) {
  const state = useState<string | null>(key, () => null)
  bindPersistence(key, state, {
    serialize: (v) => v ?? '',
    deserialize: (s) => s || null
  })
  return state
}

/** Plain string prefs. Invalid saved values fall back to default. */
export function usePersistedStringState<T extends string>(
  key: string,
  defaultValue: T,
  valid?: (s: string) => s is T
) {
  const state = useState<T>(key, () => defaultValue)
  bindPersistence(key, state, {
    serialize: (v) => v,
    deserialize: (s) => (valid ? (valid(s) ? s : defaultValue) : s as T)
  })
  return state
}

/** JSON-serialized prefs (objects / arrays). Corrupted or invalid saved values
 *  fall back to the default. Note: the persistence watch is shallow — setters
 *  must replace the value, not mutate it in place. */
export function usePersistedJsonState<T>(
  key: string,
  defaultValue: () => T,
  valid?: (v: unknown) => v is T
) {
  const state = useState<T>(key, defaultValue)
  bindPersistence(key, state, {
    serialize: (v) => JSON.stringify(v),
    deserialize: (s) => {
      try {
        const parsed = JSON.parse(s) as unknown
        return !valid || valid(parsed) ? parsed as T : defaultValue()
      } catch {
        return defaultValue()
      }
    }
  })
  return state
}

/** Re-read a boolean pref from its backing store (after importBundle on account switch). */
export function reloadPersistedBooleanState(key: string, defaultValue = false) {
  const state = useState<boolean>(key, () => defaultValue)
  if (!import.meta.client) return
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved != null ? saved === 'true' : defaultValue
  } catch {
    state.value = defaultValue
  }
}

/** Re-read a string pref from its backing store, applying the same validator
 *  usePersistedStringState uses (after importBundle, or a remote settings change). */
export function reloadPersistedStringState<T extends string>(
  key: string,
  defaultValue: T,
  valid?: (s: string) => s is T
) {
  const state = useState<T>(key, () => defaultValue)
  if (!import.meta.client) return
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved != null && (!valid || valid(saved)) ? (saved as T) : defaultValue
  } catch {
    state.value = defaultValue
  }
}

/** Re-read a nullable string pref from its backing store (after importBundle on account switch). */
export function reloadPersistedNullableStringState(key: string) {
  const state = useState<string | null>(key, () => null)
  if (!import.meta.client) return
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved ? saved : null
  } catch {
    state.value = null
  }
}

/** Re-read a JSON pref from its backing store (after importBundle on account switch),
 *  applying the same validator usePersistedJsonState uses. */
export function reloadPersistedJsonState<T>(
  key: string,
  defaultValue: () => T,
  valid?: (v: unknown) => v is T
) {
  const state = useState<T>(key, defaultValue)
  if (!import.meta.client) return
  try {
    const saved = backingStore(key)?.getItem(key)
    if (saved == null) { state.value = defaultValue(); return }
    const parsed = JSON.parse(saved) as unknown
    state.value = !valid || valid(parsed) ? parsed as T : defaultValue()
  } catch {
    state.value = defaultValue()
  }
}
