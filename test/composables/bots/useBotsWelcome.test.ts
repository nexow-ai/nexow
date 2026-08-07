// useBotsWelcome — the first-run Bots showcase flag.
//
// Tiny, but the whole point of it is DURABILITY: the pitch is shown while the fleet
// is empty, and dismissing it has to survive a reload, or a returning user is
// re-pitched every session. So what is worth protecting is where the flag is written
// (localStorage — it is an account preference, not per-window view state like the
// `-open` panel keys, which go to sessionStorage) and that a fresh session reads it
// back. The shared-singleton property matters too: the panel header and the showcase
// body both call the composable and must agree.

import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { useBotsWelcome } from '~/composables/bots/useBotsWelcome'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'

const KEY = 'nexow-bots-welcome-dismissed'

describe('useBotsWelcome', () => {
  beforeEach(async () => {
    // useState is module-global for the file: put the flag back to its first-run
    // value, let the persistence watcher drain, and only then clear storage so the
    // next case starts from a genuinely blank slate.
    useBotsWelcome().dismissed.value = false
    await nextTick()
    localStorage.clear()
    sessionStorage.clear()
    __resetPersistedStateBindingsForTests()
  })

  it('starts undismissed on a fresh account', () => {
    expect(useBotsWelcome().dismissed.value).toBe(false)
  })

  it('dismiss persists to localStorage so a returning user is not re-pitched', async () => {
    const { dismissed, dismiss } = useBotsWelcome()
    dismiss()
    expect(dismissed.value).toBe(true)

    await nextTick()
    expect(localStorage.getItem(KEY)).toBe('true')
    // Not window-scoped: dismissing on one monitor must not leave the pitch up on
    // the next window (and it belongs in the synced bundle).
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('a new session restores the dismissal from storage', () => {
    localStorage.setItem(KEY, 'true')
    __resetPersistedStateBindingsForTests() // re-bind, as a fresh page load would

    expect(useBotsWelcome().dismissed.value).toBe(true)
  })

  it('every caller shares one flag', () => {
    const header = useBotsWelcome()
    const showcase = useBotsWelcome()
    header.dismiss()
    expect(showcase.dismissed.value).toBe(true)
  })
})
