// The one and only time these codes exist outside a hash. The whole dialog is
// built around that fact:
//
//   * "DONE" IS LOCKED until the user has actually taken the codes somewhere. A
//     button you can dismiss reflexively is exactly how people end up with 2FA
//     enabled and no way back into their account.
//   * IT IS NOT DISMISSIBLE, so an errant Escape cannot cost someone their
//     recovery path.
//   * NOTHING LEAVES THE DEVICE. The download is a local Blob whose URL is
//     revoked immediately; a leaked object URL is a live link to the codes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RecoveryCodesDialog from '~/components/account/RecoveryCodesDialog.vue'

const CODES = ['aaaa-1111', 'bbbb-2222', 'cccc-3333']

const writeText = vi.fn(async () => {})
const createObjectURL = vi.fn((_blob: Blob) => 'blob:nexow/1')
const revokeObjectURL = vi.fn()
const anchorClick = vi.fn()

let originalCreate: typeof URL.createObjectURL
let originalRevoke: typeof URL.revokeObjectURL
let originalCreateElement: typeof document.createElement

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  originalCreate = URL.createObjectURL
  originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = revokeObjectURL as unknown as typeof URL.revokeObjectURL

  // Intercept the download anchor so nothing tries to navigate.
  originalCreateElement = document.createElement.bind(document)
  document.createElement = ((tag: string) => {
    const el = originalCreateElement(tag)
    if (tag === 'a') el.click = anchorClick
    return el
  }) as typeof document.createElement
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.createElement = originalCreateElement
  URL.createObjectURL = originalCreate
  URL.revokeObjectURL = originalRevoke
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(RecoveryCodesDialog, {
    props: { open: true, codes: CODES, ...props },
    attachTo: document.body
  })
  mounted.push(wrapper)
  return wrapper
}

/** UiModal teleports its body. */
const body = () => document.body
const button = (label: string) =>
  [...body().querySelectorAll('button')].find(b => b.textContent?.includes(label))
const clickButton = (label: string) =>
  button(label)!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
const doneDisabled = () => button('I have saved them')!.hasAttribute('disabled')

describe('RecoveryCodesDialog', () => {
  it('shows every code', async () => {
    await mount()

    for (const code of CODES) expect(body().textContent).toContain(code)
  })

  // The user needs to understand this is not repeatable before they close it.
  it('warns that this is the only time they are shown', async () => {
    await mount()

    expect(body().textContent).toContain('only time these codes are shown')
    expect(body().textContent).toContain('one-way hash')
  })

  // Spending a code REMOVES 2FA rather than signing you in — a surprising enough
  // behaviour that it belongs on the screen that hands them out.
  it('explains what spending a code actually does', async () => {
    await mount()

    expect(body().textContent).toContain('Each code works once')
    expect(body().textContent).toContain('removes two-factor authentication')
  })

  // An errant Escape here costs someone their way back into the account.
  it('cannot be dismissed', async () => {
    const wrapper = await mount()

    expect(wrapper.findComponent({ name: 'UiModal' }).props('dismissible')).toBe(false)
  })

  describe('the Done gate', () => {
    // A "Done" you can click reflexively is how people end up locked out.
    it('starts locked, with a prompt to take the codes first', async () => {
      await mount()

      expect(doneDisabled()).toBe(true)
      expect(body().textContent).toContain('Copy or download them to continue.')
    })

    it('unlocks after copying', async () => {
      const wrapper = await mount()
      clickButton('Copy all')
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
      await wrapper.vm.$nextTick()

      expect(doneDisabled()).toBe(false)
      expect(body().textContent).toContain('Stored somewhere safe?')
    })

    it('unlocks after downloading', async () => {
      const wrapper = await mount()
      clickButton('Download')
      await wrapper.vm.$nextTick()

      expect(doneDisabled()).toBe(false)
    })

    it('closes once the user confirms they have them', async () => {
      const wrapper = await mount()
      clickButton('Download')
      await wrapper.vm.$nextTick()

      clickButton('I have saved them')
      expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
    })

    // Reopening for a NEW set must not inherit the previous set's "taken" state,
    // or the second set can be dismissed without ever being saved.
    it('re-locks when it opens again for a new set', async () => {
      const wrapper = await mount({ open: false })
      await wrapper.setProps({ open: true })
      clickButton('Download')
      await wrapper.vm.$nextTick()
      expect(doneDisabled()).toBe(false)

      await wrapper.setProps({ open: false })
      await wrapper.setProps({ open: true })
      await wrapper.vm.$nextTick()

      expect(doneDisabled()).toBe(true)
    })
  })

  describe('copying', () => {
    it('copies the codes alone, without the file preamble', async () => {
      await mount()
      clickButton('Copy all')
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('aaaa-1111\nbbbb-2222\ncccc-3333'))
    })

    it('acknowledges the copy, then goes back to its normal label', async () => {
      const wrapper = await mount()
      clickButton('Copy all')
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
      await wrapper.vm.$nextTick()
      expect(body().textContent).toContain('Copied')

      vi.advanceTimersByTime(1600)
      await wrapper.vm.$nextTick()
      expect(body().textContent).toContain('Copy all')
    })

    // A denied clipboard must not leave the dialog looking broken: the codes are
    // on screen and selectable, and Download still works.
    it('survives a denied clipboard without claiming success', async () => {
      writeText.mockRejectedValueOnce(new Error('denied'))
      const wrapper = await mount()
      clickButton('Copy all')
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
      await wrapper.vm.$nextTick()

      expect(body().textContent).not.toContain('Copied')
      expect(doneDisabled()).toBe(true)
      expect(body().textContent).toContain('aaaa-1111')
    })
  })

  describe('downloading', () => {
    it('writes a named text file containing every code', async () => {
      await mount()
      clickButton('Download')

      expect(createObjectURL).toHaveBeenCalled()
      const blob = createObjectURL.mock.calls[0]![0]
      expect(blob.type).toContain('text/plain')
      expect(await blob.text()).toContain('aaaa-1111')
      expect(anchorClick).toHaveBeenCalled()
    })

    // The file explains itself to someone who finds it in a downloads folder
    // months later with no context.
    it('heads and foots the file so it makes sense out of context', async () => {
      await mount()
      clickButton('Download')

      const text = await createObjectURL.mock.calls[0]![0].text()
      expect(text).toContain('each one works once')
      expect(text).toContain('Generating a new set makes every code above stop working.')
    })

    // A leaked object URL is a live link to the codes for the life of the page.
    it('revokes the object URL immediately', async () => {
      await mount()
      clickButton('Download')

      expect(revokeObjectURL).toHaveBeenCalledWith('blob:nexow/1')
    })
  })

  // Selecting a code by hand is the fallback when both copy and download are
  // blocked, so each one has to select whole rather than word by word.
  it('makes each code selectable in one gesture', async () => {
    await mount()

    expect(body().querySelector('li')?.className).toContain('select-all')
  })
})
