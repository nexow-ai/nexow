// The App Lock glass. Three behaviours are what make it a lock rather than a
// decoration:
//   - it renders whenever (and only when) useAppLock reports 'locked'
//   - a physical keyboard drives the keypad, and those keys DON'T reach the
//     app's global shortcut layer underneath (bare digits switch screens there)
//   - "forgot PIN" is a destructive wipe + sign-out, never a bypass
//
// The overlay teleports to document.body, so assertions read the body.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AppLockOverlay from '~/components/account/AppLockOverlay.vue'

// No enableAutoUnmount (the BoardLinkModal precedent): clearing the teleport
// target and THEN auto-unmounting makes Vue walk nodes that are already gone.

const { unlockMock, wipeMock, signOutMock, setSkipMock } = vi.hoisted(() => ({
  unlockMock: vi.fn(),
  wipeMock: vi.fn(),
  signOutMock: vi.fn(),
  setSkipMock: vi.fn()
}))

// Refs the mocked composable hands back, so a test can flip lock/cooldown state.
const lockedRef = ref(true)
const cooldownRef = ref(0)
const skipMsRef = ref<number | null>(null)

mockNuxtImport('useAppLock', () => () => ({
  status: ref('locked'),
  locked: lockedRef,
  enabled: ref(true),
  failCount: ref(0),
  cooldownUntil: cooldownRef,
  skipMs: skipMsRef,
  skipUntil: ref<number | null>(null),
  busy: ref(false),
  unlock: unlockMock,
  wipeAndDisable: wipeMock,
  setSkipPreference: setSkipMock
}))

mockNuxtImport('useAuth', () => () => ({ signOut: signOutMock }))

const glass = () => document.body.querySelector('div[role="dialog"][aria-label="Nexow is locked"]')
const buttons = () => [...document.body.querySelectorAll('button')] as HTMLButtonElement[]
const byText = (text: string) => buttons().find((b) => b.textContent?.trim() === text)
/** How many of the four state dots are filled. Matched on `scale-110` — the
 *  empty dot's `bg-white/5` makes a `bg-white` substring test count everything. */
const filledDots = () =>
  [...document.body.querySelectorAll('[aria-hidden="true"] > span')].filter((d) =>
    d.className.includes('scale-110')
  ).length

// Dispatch on `document`, the way a real key event reaches these listeners: it
// targets the focused node and bubbles up, so the propagation path is
// window(capture) -> document -> window(bubble). An event dispatched straight AT
// `window` never enters document listeners at all.
function key(k: string): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
}

function type(keys: string): void {
  for (const k of keys) key(k)
}

// The overlay owns a window-CAPTURE keydown listener for its whole lifetime. A
// wrapper left mounted between tests keeps that listener alive, and because it
// calls stopImmediatePropagation it swallows the NEXT test's keys before that
// overlay ever sees them — so each test's mount must be torn down explicitly.
let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null
async function mountGlass() {
  wrapper = await mountSuspended(AppLockOverlay)
  return wrapper
}

beforeEach(() => {
  lockedRef.value = true
  cooldownRef.value = 0
  skipMsRef.value = null
  unlockMock.mockReset().mockResolvedValue({ ok: true, failCount: 0, retryAt: 0, throttled: false })
  wipeMock.mockReset().mockResolvedValue(undefined)
  signOutMock.mockReset().mockResolvedValue(undefined)
  setSkipMock.mockReset().mockImplementation(async (ms: number | null) => {
    skipMsRef.value = ms
  })
  // jsdom/happy-dom has no reload; the wipe path calls it.
  Object.defineProperty(window, 'location', { value: { reload: vi.fn() }, writable: true })
})

afterEach(() => {
  // Unmount BEFORE clearing the teleport target: the other order makes Vue walk
  // nodes that are already gone.
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('AppLockOverlay', () => {
  it('renders only while locked', async () => {
    lockedRef.value = false
    await mountGlass()
    expect(glass()).toBeNull()
  })

  it('takes a PIN from the physical keyboard and unlocks', async () => {
    const wrapper = await mountGlass()
    expect(glass()).not.toBeNull()

    type('12')
    await wrapper.vm.$nextTick()
    expect(filledDots()).toBe(2)

    // Backspace edits the entry.
    key('Backspace')
    await wrapper.vm.$nextTick()
    expect(filledDots()).toBe(1)

    type('234')
    await new Promise((r) => setTimeout(r, 220)) // the pad's paint-then-submit delay
    expect(unlockMock).toHaveBeenCalledWith('1234')
  })

  it('swallows keys so the app underneath never sees them', async () => {
    await mountGlass()
    // The app binds its shortcuts on document; the glass captures at window.
    const appShortcut = vi.fn()
    document.addEventListener('keydown', appShortcut)
    try {
      type('7')
      // A non-PIN key must be swallowed too — nothing below the glass may act.
      key('k')
      expect(appShortcut).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', appShortcut)
    }
  })

  it('a wrong PIN clears the entry so the next attempt can be typed straight away', async () => {
    unlockMock.mockResolvedValue({ ok: false, failCount: 1, retryAt: 0, throttled: false })
    const wrapper = await mountGlass()

    type('9999')
    await new Promise((r) => setTimeout(r, 260))
    await wrapper.vm.$nextTick()
    expect(document.body.textContent).toContain('Wrong PIN')

    // The shake runs, then the dots reset — a stuck 4/4 entry would lock the
    // user out of retrying (push() refuses a 5th digit).
    await new Promise((r) => setTimeout(r, 500))
    await wrapper.vm.$nextTick()
    expect(filledDots()).toBe(0)
  })

  it('refuses input while the throttle cooldown is running', async () => {
    cooldownRef.value = Date.now() + 30_000
    const wrapper = await mountGlass()
    await wrapper.vm.$nextTick()

    type('1234')
    await new Promise((r) => setTimeout(r, 220))
    expect(unlockMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toMatch(/Too many attempts/)
  })

  it('offers a persistent skip radio group that can be cleared', async () => {
    const wrapper = await mountGlass()
    expect(document.body.textContent).toContain("Don't ask again")
    expect(document.body.textContent).toContain('15 min')
    expect(document.body.textContent).toContain('1 week')

    const hour = buttons().find((b) => b.textContent?.trim() === '1 hour')
    expect(hour).toBeTruthy()
    hour!.click()
    await wrapper.vm.$nextTick()
    expect(setSkipMock).toHaveBeenCalledWith(60 * 60_000)
    expect(hour!.getAttribute('aria-checked')).toBe('true')

    // Same option again clears — empty writes skipUntil as null on unlock.
    hour!.click()
    await wrapper.vm.$nextTick()
    expect(setSkipMock).toHaveBeenCalledWith(null)
    expect(hour!.getAttribute('aria-checked')).toBe('false')
  })

  it('forgot-PIN is a wipe + sign-out, not a way in', async () => {
    const wrapper = await mountGlass()
    byText('Forgot PIN?')!.click()
    await wrapper.vm.$nextTick()

    expect(document.body.textContent).toContain('permanently erased')
    // Reaching the confirm must never have unlocked anything.
    expect(unlockMock).not.toHaveBeenCalled()

    byText('Erase keys & sign out')!.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(wipeMock).toHaveBeenCalled()
    expect(signOutMock).toHaveBeenCalled()
  })
})
