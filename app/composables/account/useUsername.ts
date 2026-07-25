// Username rules + a live availability checker, shared by the sign-up form and
// the profile editor so both validate identically. The handle is the public
// community identity, so it's constrained tighter than a display name:
// lowercase a–z, 0–9 and underscore, 3–24 chars. Kept in step with the
// profiles_username_format DB constraint and server/api/auth/username.post.ts.

import { ref, computed, watch, onScopeDispose, type Ref } from 'vue'

export const USERNAME_MIN = 3
export const USERNAME_MAX = 24
export const USERNAME_RE = /^[a-z0-9_]{3,24}$/

/** Lowercase + trim — the canonical form we store and compare on. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase()
}

export type UsernameReason = 'empty' | 'short' | 'long' | 'charset' | 'ok'

/** Pure format check (no network). Returns why it's invalid, or 'ok'. */
export function checkUsernameFormat(raw: string): UsernameReason {
  const s = normalizeUsername(raw)
  if (!s) return 'empty'
  if (s.length < USERNAME_MIN) return 'short'
  if (s.length > USERNAME_MAX) return 'long'
  if (!USERNAME_RE.test(s)) return 'charset'
  return 'ok'
}

/** Turn an arbitrary string (a name or email) into a handle-shaped candidate:
 *  the email local-part, accent-stripped, lowercased, non-[a-z0-9_] dropped, and
 *  capped at the max length. May come back shorter than the minimum (or empty). */
export function toHandleCandidate(raw: string | null | undefined): string {
  if (!raw) return ''
  const base = raw.includes('@') ? raw.split('@')[0] ?? '' : raw
  return base
    .normalize('NFKD') // decompose accents: "José" → "Jose"
    .replace(/[̀-ͯ]/g, '') // strip the combining diacritical marks
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '')
    .slice(0, USERNAME_MAX)
}

/** Best-effort handle suggestion from ordered seeds (e.g. display name, then
 *  email). Returns the first seed that yields a valid-length handle, else ''. */
export function suggestUsername(...seeds: Array<string | null | undefined>): string {
  for (const seed of seeds) {
    const candidate = toHandleCandidate(seed)
    if (candidate.length >= USERNAME_MIN) return candidate
  }
  return ''
}

export type UsernameState = 'idle' | 'invalid' | 'checking' | 'available' | 'taken' | 'error'

export interface UsernameStatus {
  state: UsernameState
  // Only set when state === 'invalid'.
  reason?: UsernameReason
}

// ~400ms after the last keystroke feels responsive without hammering the route.
const DEBOUNCE_MS = 400

/**
 * Track availability of the handle in `source` as the user types: format-validate
 * locally, then debounce a call to the availability route. `opts.ignore` lets the
 * profile editor treat the user's *own* current handle as fine (not "taken").
 *
 * Must be called from a component/composable setup scope (it registers a watcher
 * and cleans its timer up on scope dispose).
 */
export function useUsernameAvailability(
  source: Ref<string>,
  opts: { ignore?: () => string | null | undefined } = {}
) {
  const auth = useAuth()
  const status = ref<UsernameStatus>({ state: 'idle' })

  let timer: ReturnType<typeof setTimeout> | null = null
  // Guards against an out-of-order response overwriting a newer one.
  let seq = 0

  function clearTimer() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  watch(
    source,
    (raw) => {
      clearTimer()
      seq++
      const value = normalizeUsername(raw)

      // Editing your own handle back to what it already is → nothing to check.
      const ignore = opts.ignore?.()
      if (ignore && value === normalizeUsername(ignore)) {
        status.value = { state: 'idle' }
        return
      }

      const reason = checkUsernameFormat(value)
      if (reason !== 'ok') {
        // Empty field reads as neutral, not an error.
        status.value = reason === 'empty' ? { state: 'idle' } : { state: 'invalid', reason }
        return
      }

      status.value = { state: 'checking' }
      const mySeq = seq
      timer = setTimeout(async () => {
        try {
          const { available } = await auth.checkUsername(value)
          if (mySeq !== seq) return // superseded by a newer keystroke
          status.value = { state: available ? 'available' : 'taken' }
        } catch {
          if (mySeq !== seq) return
          status.value = { state: 'error' }
        }
      }, DEBOUNCE_MS)
    },
    { immediate: true }
  )

  onScopeDispose(clearTimer)

  return { status }
}

export type UsernameTone = 'muted' | 'success' | 'error'

/**
 * Map a username status to the presentational bits both the sign-up form and the
 * profile editor render identically: the little helper line, its colour, the
 * input ring colour, and the trailing icon. Strings live under
 * `account.auth.username.*` (shared by both surfaces).
 */
export function useUsernameFeedback(status: Ref<UsernameStatus>) {
  const { t } = useI18n({ useScope: 'global' })

  const message = computed<{ text: string, tone: UsernameTone }>(() => {
    const s = status.value
    switch (s.state) {
      case 'checking': return { text: t('account.auth.username.checking'), tone: 'muted' }
      case 'available': return { text: t('account.auth.username.available'), tone: 'success' }
      case 'taken': return { text: t('account.auth.username.taken'), tone: 'error' }
      case 'error': return { text: t('account.auth.username.error'), tone: 'error' }
      case 'invalid': return { text: t(`account.auth.username.invalid.${s.reason ?? 'charset'}`), tone: 'error' }
      default: return { text: t('account.auth.username.hint'), tone: 'muted' }
    }
  })

  const toneClass = computed(() => (
    { muted: 'text-muted', success: 'text-success', error: 'text-error' }[message.value.tone]
  ))

  const color = computed<'primary' | 'success' | 'error'>(() => {
    const st = status.value.state
    if (st === 'available') return 'success'
    if (st === 'taken' || st === 'invalid' || st === 'error') return 'error'
    return 'primary'
  })

  const icon = computed<{ name: string, class: string } | null>(() => {
    switch (status.value.state) {
      case 'checking': return { name: 'i-lucide-loader-circle', class: 'size-4 animate-spin text-dimmed' }
      case 'available': return { name: 'i-lucide-check', class: 'size-4 text-success' }
      case 'taken':
      case 'invalid':
      case 'error': return { name: 'i-lucide-x', class: 'size-4 text-error' }
      default: return null
    }
  })

  return { message, toneClass, color, icon }
}
