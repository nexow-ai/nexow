// Handle rules + the live availability checker shared by the sign-up form and the
// profile editor.
//
// Two classes of regression matter here. (1) The format rules are a MIRROR of the
// profiles_username_format DB constraint and of server/api/auth/username.post.ts —
// if the client accepts something the DB rejects, sign-up fails after the account
// row is created. (2) The checker is a debounced network state machine, and the
// source calls out the failure it guards against: an out-of-order response
// overwriting a newer one, i.e. the user is told "available" about a handle they
// already typed past. Both branches of the `seq` guard are exercised below, plus
// the scope-dispose cleanup that stops a torn-down form from firing a request.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { effectScope, nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import {
  USERNAME_MAX,
  USERNAME_MIN,
  checkUsernameFormat,
  normalizeUsername,
  suggestUsername,
  toHandleCandidate,
  useUsernameAvailability,
  useUsernameFeedback,
  type UsernameStatus
} from '~/composables/account/useUsername'

type Lookup = { available: boolean, valid: boolean }

const { auth } = vi.hoisted(() => ({
  auth: {
    // Params are declared so `checkUsername.mock.calls[0][0]` is indexable — a
    // zero-arity vi.fn() gives an empty call tuple and won't compile.
    checkUsername: vi.fn(async (_username: string): Promise<Lookup> => ({ available: true, valid: true }))
  }
}))

mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))

describe('username format rules', () => {
  it('normalizes to the stored/compared canonical form', () => {
    expect(normalizeUsername('  Ada_Lovelace  ')).toBe('ada_lovelace')
    expect(normalizeUsername('')).toBe('')
  })

  it('names WHY a handle is rejected, so the form can say it', () => {
    expect(checkUsernameFormat('')).toBe('empty')
    expect(checkUsernameFormat('   ')).toBe('empty')
    expect(checkUsernameFormat('ab')).toBe('short')
    expect(checkUsernameFormat('a'.repeat(USERNAME_MAX + 1))).toBe('long')
    expect(checkUsernameFormat('bad-name')).toBe('charset')
    expect(checkUsernameFormat('bad name')).toBe('charset')
    expect(checkUsernameFormat('josé_x')).toBe('charset')
    expect(checkUsernameFormat('ada_lovelace1')).toBe('ok')
  })

  it('accepts exactly the boundary lengths the DB constraint allows', () => {
    expect(checkUsernameFormat('a'.repeat(USERNAME_MIN))).toBe('ok')
    expect(checkUsernameFormat('a'.repeat(USERNAME_MAX))).toBe('ok')
  })

  it('treats uppercase input as its lowercased handle, not as a charset error', () => {
    expect(checkUsernameFormat('AdaLovelace')).toBe('ok')
  })
})

describe('toHandleCandidate', () => {
  it('takes the email local-part', () => {
    expect(toHandleCandidate('ada.lovelace@example.com')).toBe('adalovelace')
  })

  it('strips accents rather than dropping the letters underneath', () => {
    expect(toHandleCandidate('José Álvarez')).toBe('josealvarez')
  })

  it('caps at the maximum length', () => {
    expect(toHandleCandidate('a'.repeat(80))).toHaveLength(USERNAME_MAX)
  })

  it('answers empty for nothing usable', () => {
    expect(toHandleCandidate(null)).toBe('')
    expect(toHandleCandidate(undefined)).toBe('')
    expect(toHandleCandidate('')).toBe('')
    expect(toHandleCandidate('!!! ???')).toBe('')
  })

  it('may legitimately come back TOO SHORT — callers must re-validate', () => {
    const candidate = toHandleCandidate('Jo')
    expect(candidate).toBe('jo')
    expect(checkUsernameFormat(candidate)).toBe('short')
  })
})

describe('suggestUsername', () => {
  it('takes the first seed that yields a usable handle', () => {
    expect(suggestUsername('Ada Lovelace', 'ada@example.com')).toBe('adalovelace')
  })

  it('skips seeds that are unusable and falls through to the next', () => {
    expect(suggestUsername(null, '!!', 'Jo', 'ada@example.com')).toBe('ada')
  })

  it('answers empty when no seed works, rather than a too-short handle', () => {
    expect(suggestUsername(null, undefined, '!!', 'Jo')).toBe('')
  })
})

describe('useUsernameAvailability', () => {
  let scope: ReturnType<typeof effectScope>

  beforeEach(() => {
    vi.useFakeTimers()
    auth.checkUsername.mockReset()
    auth.checkUsername.mockResolvedValue({ available: true, valid: true })
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
  })

  /** Bind the checker inside a disposable scope (it registers a watcher + timer). */
  function bind(source: Ref<string>, opts: { ignore?: () => string | null | undefined } = {}) {
    let api: ReturnType<typeof useUsernameAvailability> | null = null
    scope.run(() => {
      api = useUsernameAvailability(source, opts)
    })
    return api as unknown as ReturnType<typeof useUsernameAvailability>
  }

  it('reads an empty field as neutral and never hits the network', async () => {
    const api = bind(ref(''))
    await nextTick()
    expect(api.status.value).toEqual({ state: 'idle' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(auth.checkUsername).not.toHaveBeenCalled()
  })

  it('rejects a malformed handle locally, with the reason, and skips the request', async () => {
    const source = ref('bad-name')
    const api = bind(source)
    await nextTick()
    expect(api.status.value).toEqual({ state: 'invalid', reason: 'charset' })

    source.value = 'ab'
    await nextTick()
    expect(api.status.value).toEqual({ state: 'invalid', reason: 'short' })

    await vi.advanceTimersByTimeAsync(1000)
    expect(auth.checkUsername).not.toHaveBeenCalled()
  })

  it('goes checking → available, asking about the NORMALIZED handle', async () => {
    const api = bind(ref('  Ada_Lovelace '))
    await nextTick()
    expect(api.status.value.state).toBe('checking')

    await vi.advanceTimersByTimeAsync(400)
    expect(auth.checkUsername).toHaveBeenCalledTimes(1)
    expect(auth.checkUsername.mock.calls[0]![0]).toBe('ada_lovelace')
    expect(api.status.value).toEqual({ state: 'available' })
  })

  it('reports a handle already claimed as taken', async () => {
    auth.checkUsername.mockResolvedValue({ available: false, valid: true })
    const api = bind(ref('ada_lovelace'))
    await vi.advanceTimersByTimeAsync(400)
    expect(api.status.value).toEqual({ state: 'taken' })
  })

  it('surfaces a failed lookup as error, not as "available"', async () => {
    auth.checkUsername.mockRejectedValue(new Error('offline'))
    const api = bind(ref('ada_lovelace'))
    await vi.advanceTimersByTimeAsync(400)
    expect(api.status.value).toEqual({ state: 'error' })
  })

  it('debounces a burst of keystrokes into ONE request, for the last value typed', async () => {
    const source = ref('ada')
    bind(source)
    await nextTick()
    for (const next of ['adal', 'adalo', 'adalov']) {
      await vi.advanceTimersByTimeAsync(100)
      source.value = next
      await nextTick()
    }
    await vi.advanceTimersByTimeAsync(400)

    expect(auth.checkUsername).toHaveBeenCalledTimes(1)
    expect(auth.checkUsername.mock.calls[0]![0]).toBe('adalov')
  })

  it('treats the editor\'s OWN current handle as nothing to check', async () => {
    const source = ref('ada_lovelace')
    const api = bind(source, { ignore: () => 'Ada_Lovelace' })
    await nextTick()
    expect(api.status.value).toEqual({ state: 'idle' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(auth.checkUsername).not.toHaveBeenCalled()

    // …but a genuinely different handle still gets checked.
    source.value = 'ada_byron'
    await nextTick()
    await vi.advanceTimersByTimeAsync(400)
    expect(auth.checkUsername).toHaveBeenCalledTimes(1)
    expect(api.status.value).toEqual({ state: 'available' })
  })

  it('drops a stale in-flight answer instead of overwriting a newer keystroke', async () => {
    let settleFirst!: (v: Lookup) => void
    auth.checkUsername.mockImplementationOnce(
      () => new Promise<Lookup>((resolve) => { settleFirst = resolve })
    )
    auth.checkUsername.mockResolvedValue({ available: false, valid: true })

    const source = ref('ada_lovelace')
    const api = bind(source)
    await nextTick()
    await vi.advanceTimersByTimeAsync(400)
    expect(auth.checkUsername).toHaveBeenCalledTimes(1)

    // The user types on while the first lookup is still out.
    source.value = 'ada_byron'
    await nextTick()
    expect(api.status.value.state).toBe('checking')

    // The stale answer lands — it must NOT claim ada_byron is available.
    settleFirst({ available: true, valid: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.status.value.state).toBe('checking')

    // The newer lookup is the one that decides.
    await vi.advanceTimersByTimeAsync(400)
    expect(auth.checkUsername).toHaveBeenLastCalledWith('ada_byron')
    expect(api.status.value).toEqual({ state: 'taken' })
  })

  it('drops a stale FAILURE too, so an old error cannot redden a fresh handle', async () => {
    let rejectFirst!: (e: Error) => void
    auth.checkUsername.mockImplementationOnce(
      () => new Promise<Lookup>((_resolve, reject) => { rejectFirst = reject })
    )
    auth.checkUsername.mockResolvedValue({ available: true, valid: true })

    const source = ref('ada_lovelace')
    const api = bind(source)
    await nextTick()
    await vi.advanceTimersByTimeAsync(400)

    source.value = 'ada_byron'
    await nextTick()
    rejectFirst(new Error('offline'))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.status.value.state).toBe('checking')

    await vi.advanceTimersByTimeAsync(400)
    expect(api.status.value).toEqual({ state: 'available' })
  })

  it('cancels a pending check when the form is torn down', async () => {
    bind(ref('ada_lovelace'))
    await nextTick()
    scope.stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(auth.checkUsername).not.toHaveBeenCalled()
  })
})

describe('useUsernameFeedback', () => {
  it('maps every state to its line, tone, ring colour and icon', () => {
    const status = ref<UsernameStatus>({ state: 'idle' })
    const fb = useUsernameFeedback(status)

    expect(fb.message.value).toEqual({ text: 'account.auth.username.hint', tone: 'muted' })
    expect(fb.toneClass.value).toBe('text-muted')
    expect(fb.color.value).toBe('primary')
    expect(fb.icon.value).toBeNull()

    status.value = { state: 'checking' }
    expect(fb.message.value.text).toBe('account.auth.username.checking')
    expect(fb.color.value).toBe('primary')
    expect(fb.icon.value?.name).toBe('i-lucide-loader-circle')

    status.value = { state: 'available' }
    expect(fb.message.value).toEqual({ text: 'account.auth.username.available', tone: 'success' })
    expect(fb.toneClass.value).toBe('text-success')
    expect(fb.color.value).toBe('success')
    expect(fb.icon.value?.name).toBe('i-lucide-check')

    status.value = { state: 'taken' }
    expect(fb.message.value).toEqual({ text: 'account.auth.username.taken', tone: 'error' })
    expect(fb.toneClass.value).toBe('text-error')
    expect(fb.color.value).toBe('error')
    expect(fb.icon.value?.name).toBe('i-lucide-x')

    status.value = { state: 'error' }
    expect(fb.message.value.text).toBe('account.auth.username.error')
    expect(fb.color.value).toBe('error')
  })

  it('points at the reason-specific line for an invalid handle', () => {
    const status = ref<UsernameStatus>({ state: 'invalid', reason: 'short' })
    const fb = useUsernameFeedback(status)
    expect(fb.message.value.text).toBe('account.auth.username.invalid.short')
    expect(fb.color.value).toBe('error')
    expect(fb.icon.value?.name).toBe('i-lucide-x')

    // A reason-less 'invalid' must still resolve to a real i18n leaf, never
    // `...invalid.undefined` (which would render as a raw key on screen).
    status.value = { state: 'invalid' }
    expect(fb.message.value.text).toBe('account.auth.username.invalid.charset')
  })
})
