// Persist a useState value to localStorage on the client. Mirrors the pattern in
// useToolbar / useWorkspaceRail / useHeaderChrome: useState + a per-key init
// guard + load on first call + watch writes back.

const initializedKeys = new Set<string>()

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
    try {
      const saved = localStorage.getItem(key)
      if (saved != null) state.value = deserialize(saved)
    }
    catch {}

    watch(state, (v) => {
      try { localStorage.setItem(key, serialize(v)) }
      catch {}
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

/** Re-read a boolean pref from localStorage (after importBundle on account switch). */
export function reloadPersistedBooleanState(key: string, defaultValue = false) {
  const state = useState<boolean>(key, () => defaultValue)
  if (!import.meta.client) return
  try {
    const saved = localStorage.getItem(key)
    state.value = saved != null ? saved === 'true' : defaultValue
  } catch {
    state.value = defaultValue
  }
}

/** Re-read a nullable string pref from localStorage (after importBundle on account switch). */
export function reloadPersistedNullableStringState(key: string) {
  const state = useState<string | null>(key, () => null)
  if (!import.meta.client) return
  try {
    const saved = localStorage.getItem(key)
    state.value = saved ? saved : null
  } catch {
    state.value = null
  }
}
