// The settings-side PIN dialog. What matters here beyond "it collects 4 digits":
//   - the physical keyboard drives it (nothing in the dialog is focused, so this
//     only works because the dialog captures at window)
//   - those digits never reach the app's global shortcut layer (bare digits
//     switch screens there — this must hold wherever the dialog is opened from)
//   - a confirm mismatch restarts the choice instead of enabling anything
//   - it shares the lock screen's attempt throttle, so it can't be used as a
//     cheaper PIN-guessing oracle
//
// The dialog teleports to document.body, so assertions read the body.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AppLockPinDialog from '~/components/account/AppLockPinDialog.vue'

const { enableMock, disableMock, changeMock, verifyMock } = vi.hoisted(() => ({
  enableMock: vi.fn(),
  disableMock: vi.fn(),
  changeMock: vi.fn(),
  verifyMock: vi.fn()
}))

const cooldownRef = ref(0)

mockNuxtImport('useAppLock', () => () => ({
  status: ref('unlocked'),
  locked: ref(false),
  enabled: ref(true),
  failCount: ref(0),
  cooldownUntil: cooldownRef,
  busy: ref(false),
  unlock: vi.fn(),
  verify: verifyMock,
  enable: enableMock,
  disable: disableMock,
  changePin: changeMock
}))

const OK = { ok: true, failCount: 0, retryAt: 0, throttled: false }
const WRONG = { ok: false, failCount: 1, retryAt: 0, throttled: false }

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

/** The pad submits on a paint delay, and each step awaits an async call. */
const settle = () => new Promise((r) => setTimeout(r, 260))

// Same reason as AppLockOverlay.test: the window-CAPTURE listener outlives an
// un-unmounted wrapper and would swallow the next test's keys.
let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null
async function openDialog(mode: 'enable' | 'change' | 'disable') {
  wrapper = await mountSuspended(AppLockPinDialog, { props: { open: true, mode } })
  return wrapper
}

beforeEach(() => {
  cooldownRef.value = 0
  enableMock.mockReset().mockResolvedValue(undefined)
  changeMock.mockReset().mockResolvedValue(OK)
  disableMock.mockReset().mockResolvedValue(OK)
  verifyMock.mockReset().mockResolvedValue(OK)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('AppLockPinDialog', () => {
  it('enables from the keyboard: choose then confirm', async () => {
    const w = await openDialog('enable')
    expect(document.body.textContent).toContain('Choose a 4-digit PIN')

    type('1234')
    await settle()
    await w.vm.$nextTick()
    expect(document.body.textContent).toContain('Enter it again to confirm')
    expect(enableMock).not.toHaveBeenCalled()

    type('1234')
    await settle()
    expect(enableMock).toHaveBeenCalledWith('1234')
  })

  it('keeps PIN digits away from the app shortcut layer', async () => {
    await openDialog('enable')
    const appShortcut = vi.fn()
    document.addEventListener('keydown', appShortcut)
    try {
      type('1234')
      expect(appShortcut).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', appShortcut)
    }
  })

  it('a confirm mismatch restarts the choice and enables nothing', async () => {
    const w = await openDialog('enable')
    type('1111')
    await settle()
    type('2222')
    await settle()
    await w.vm.$nextTick()

    expect(enableMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("PINs didn't match")

    // Back at "choose": a fresh pair must be what gets enabled. The pad refuses
    // input until its shake finishes and clears the entry.
    await new Promise((r) => setTimeout(r, 500))
    type('3333')
    await settle()
    type('3333')
    await settle()
    expect(enableMock).toHaveBeenCalledWith('3333')
  })

  it('change verifies the current PIN before rotating, and stops on a wrong one', async () => {
    verifyMock.mockResolvedValue(WRONG)
    const w = await openDialog('change')
    expect(document.body.textContent).toContain('Enter your current PIN')

    type('0000')
    await settle()
    await w.vm.$nextTick()
    expect(document.body.textContent).toContain('Wrong PIN')
    expect(changeMock).not.toHaveBeenCalled()

    // Right one: current → new → confirm.
    verifyMock.mockResolvedValue(OK)
    await new Promise((r) => setTimeout(r, 500)) // let the shake reset the pad
    type('1111')
    await settle()
    type('2222')
    await settle()
    type('2222')
    await settle()
    expect(changeMock).toHaveBeenCalledWith('1111', '2222')
  })

  it('disable is a single step that goes straight through the throttled check', async () => {
    disableMock.mockResolvedValue(WRONG)
    const w = await openDialog('disable')
    type('9999')
    await settle()
    await w.vm.$nextTick()
    expect(disableMock).toHaveBeenCalledWith('9999')
    expect(document.body.textContent).toContain('Wrong PIN')
  })

  it('refuses input while the shared cooldown is running', async () => {
    cooldownRef.value = Date.now() + 30_000
    const w = await openDialog('enable')
    await w.vm.$nextTick()

    type('1234')
    await settle()
    expect(enableMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toMatch(/Too many attempts/)
  })
})
