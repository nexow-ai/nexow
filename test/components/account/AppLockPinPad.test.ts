// The 4-digit keypad shared by the lock-screen glass and the settings dialogs.
//
// It is the one surface in the app where the user types blind, so what it
// promises is narrow and exact: four dots that track the entry, one auto-submit
// on the fourth digit and never a fifth, a physical keyboard that works without
// anything being focused, and a hard stop while the parent is busy or the pad is
// shaking. The parent owns what "submit" means — the pad only ever hands over the
// string once and waits to be told reset() or shake().

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import AppLockPinPad from '~/components/account/AppLockPinPad.vue'

const { hapticMock } = vi.hoisted(() => ({ hapticMock: vi.fn((_pattern?: string) => {}) }))

mockNuxtImport('useHaptics', () => () => ({
  hapticsEnabled: ref(true),
  hapticsAvailable: ref(true),
  haptic: hapticMock,
  silence: vi.fn()
}))

/** The pad's exposed control surface (defineExpose). */
interface PadApi {
  handleKey: (e: KeyboardEvent) => boolean
  reset: () => void
  shake: () => void
}

let wrapper: VueWrapper | null = null

async function mountPad(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  wrapper = await mountSuspended(AppLockPinPad, { props, slots })
  return wrapper
}

const api = (w: VueWrapper): PadApi => w.vm as unknown as PadApi

/** Every dot, in order. Filled ones scale up; a shaking pad paints all four red. */
const dots = (w: VueWrapper) => w.findAll('span.rounded-full.size-3, span.size-3.rounded-full')
const filled = (w: VueWrapper) => dots(w).filter((d) => d.classes().includes('scale-110')).length

function keyButton(w: VueWrapper, label: string) {
  const hit = w.findAll('button').find((b) => b.text().trim() === label)
  expect(hit, `no key labelled ${label}`).toBeTruthy()
  return hit!
}

const backspace = (w: VueWrapper) => w.find('button[aria-label="Delete last digit"]')

async function tap(w: VueWrapper, digits: string) {
  for (const d of digits) await keyButton(w, d).trigger('click')
}

/** A real key event: dispatched at document, the way a focused node's key bubbles. */
function pressKey(key: string, init: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

/** The pad waits a paint (140ms) before handing the PIN over. */
const settle = () => new Promise((r) => setTimeout(r, 220))

beforeEach(() => {
  hapticMock.mockClear()
})

afterEach(() => {
  // The document keydown listener lives for as long as the pad is mounted; a
  // leaked one would eat the next test's keys.
  wrapper?.unmount()
  wrapper = null
})

describe('AccountAppLockPinPad', () => {
  it('renders four empty dots and a full keypad', async () => {
    const w = await mountPad()
    expect(dots(w)).toHaveLength(4)
    expect(filled(w)).toBe(0)

    for (const d of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) {
      expect(keyButton(w, d).exists()).toBe(true)
    }
    expect(backspace(w).exists()).toBe(true)
    // Backspace is dead until there is something to delete.
    expect(backspace(w).attributes('disabled')).toBeDefined()
  })

  it('fills a dot per key, submits on the fourth and refuses a fifth', async () => {
    const w = await mountPad()
    await tap(w, '12')
    expect(filled(w)).toBe(2)
    expect(hapticMock).toHaveBeenCalledTimes(2)

    await tap(w, '34')
    expect(filled(w)).toBe(4)
    // A fifth key is swallowed — the entry is already the whole PIN.
    await tap(w, '9')
    expect(filled(w)).toBe(4)

    await settle()
    expect(w.emitted('submit')).toEqual([['1234']])
  })

  it('backspace deletes the last digit and stops at empty', async () => {
    const w = await mountPad()
    await tap(w, '77')
    expect(backspace(w).attributes('disabled')).toBeUndefined()

    await backspace(w).trigger('click')
    expect(filled(w)).toBe(1)
    await backspace(w).trigger('click')
    expect(filled(w)).toBe(0)
    expect(backspace(w).attributes('disabled')).toBeDefined()
  })

  it('takes physical keys with nothing focused, and ignores modified ones', async () => {
    const w = await mountPad()
    pressKey('7')
    pressKey('8')
    await w.vm.$nextTick()
    expect(filled(w)).toBe(2)

    // Cmd/Ctrl/Alt combinations belong to the browser and the app, not the pad.
    pressKey('1', { metaKey: true })
    pressKey('2', { ctrlKey: true })
    pressKey('3', { altKey: true })
    // …and so does everything that isn't a digit.
    pressKey('a')
    await w.vm.$nextTick()
    expect(filled(w)).toBe(2)

    pressKey('Backspace')
    await w.vm.$nextTick()
    expect(filled(w)).toBe(1)

    pressKey('Delete')
    await w.vm.$nextTick()
    expect(filled(w)).toBe(0)
  })

  it('reports back which keys it consumed, for the host that captures at window', async () => {
    const w = await mountPad()
    const pad = api(w)
    expect(pad.handleKey(new KeyboardEvent('keydown', { key: '4' }))).toBe(true)
    expect(pad.handleKey(new KeyboardEvent('keydown', { key: 'Backspace' }))).toBe(true)
    expect(pad.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false)
    expect(pad.handleKey(new KeyboardEvent('keydown', { key: '4', ctrlKey: true }))).toBe(false)
  })

  it('disabled greys the pad out, clears the entry and swallows input', async () => {
    const w = await mountPad()
    await tap(w, '12')
    expect(filled(w)).toBe(2)

    await w.setProps({ disabled: true })
    // Half a PIN left on screen through a cooldown is a half-PIN someone can read.
    expect(filled(w)).toBe(0)
    expect(keyButton(w, '5').attributes('disabled')).toBeDefined()
    expect(backspace(w).attributes('disabled')).toBeDefined()

    pressKey('5')
    await w.vm.$nextTick()
    expect(filled(w)).toBe(0)
  })

  it('verifying pulses the dots and holds further input', async () => {
    const w = await mountPad({ verifying: true })
    expect(w.find('.animate-pulse').exists()).toBe(true)
    expect(keyButton(w, '5').attributes('disabled')).toBeDefined()

    pressKey('5')
    await w.vm.$nextTick()
    expect(filled(w)).toBe(0)
    expect(w.emitted('submit')).toBeUndefined()
  })

  it('shake() paints the dots red, buzzes an error and clears for the next try', async () => {
    const w = await mountPad()
    await tap(w, '999')
    hapticMock.mockClear()

    api(w).shake()
    await w.vm.$nextTick()
    expect(w.find('.applock-shake').exists()).toBe(true)
    expect(dots(w).every((d) => d.classes().includes('border-red-400'))).toBe(true)
    expect(hapticMock).toHaveBeenCalledWith('error')

    // Input is refused for as long as the choreography runs.
    await tap(w, '1')
    expect(dots(w).every((d) => d.classes().includes('border-red-400'))).toBe(true)

    await new Promise((r) => setTimeout(r, 520))
    await w.vm.$nextTick()
    expect(w.find('.applock-shake').exists()).toBe(false)
    expect(filled(w)).toBe(0)
  })

  it('reset() cancels the pending submit so a parent can abort mid-flight', async () => {
    const w = await mountPad()
    await tap(w, '1234')
    api(w).reset()
    await settle()
    expect(w.emitted('submit')).toBeUndefined()
    expect(filled(w)).toBe(0)
  })

  it('compact shrinks the keys for a dialog', async () => {
    const w = await mountPad({ compact: true })
    expect(keyButton(w, '1').classes()).toContain('size-12')

    const full = await mountSuspended(AppLockPinPad)
    expect(full.findAll('button')[0]!.classes()).toContain('size-16')
    full.unmount()
  })

  it('renders whatever the host drops into the empty bottom-left slot', async () => {
    const w = await mountPad({}, { 'bottom-left': '<a href="#reset">Forgot?</a>' })
    expect(w.find('a[href="#reset"]').text()).toBe('Forgot?')
  })
})
