// Sign-out is the one modal that can destroy a privacy-mode user's only copy of
// their workspace, so what it promises per storage mode is the whole point:
// cloud mode offers exactly ONE action, privacy mode offers a safe default
// (bank first) plus a destructive option that must ask a second time. These
// tests pin those branches, the second confirm, and the fact that re-opening
// always lands back on the choice step rather than on the armed erase.
//
// UiModal wraps @nuxt/ui's UModal, which teleports its panel to document.body —
// assertions read the document, not the wrapper.

import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SignOutModal from '~/components/account/SignOutModal.vue'

const buttons = (): HTMLButtonElement[] =>
  [...document.body.querySelectorAll('button')] as HTMLButtonElement[]

/** The teleported button whose text contains `text` (buttons carry hint copy). */
function button(text: string): HTMLButtonElement {
  const hit = buttons().find((b) => (b.textContent ?? '').includes(text))
  if (!hit) throw new Error(`no button containing "${text}"`)
  return hit
}

function hasButton(text: string): boolean {
  return buttons().some((b) => (b.textContent ?? '').includes(text))
}

const text = () => document.body.textContent ?? ''

// The safe privacy option and the destructive one both start with "Sign out",
// so match on their hint copy, which is unique.
const KEEP = 'Your workspace is saved under your account on this device'
const ERASE = 'Nothing is kept'

const mount = (props: { open?: boolean, mode?: 'cloud' | 'local', busy?: boolean } = {}) =>
  mountSuspended(SignOutModal, { props: { open: true, mode: 'local', ...props } })

afterEach(() => {
  document.body.innerHTML = ''
})

describe('SignOutModal — cloud mode', () => {
  it('offers one action and says the work lives in the cloud', async () => {
    await mount({ mode: 'cloud' })
    expect(text()).toContain("Your work stays safe in your account's cloud.")
    expect(text()).toContain('Signing out cleans this device')
    // No bank/erase fork exists when the cloud holds the workspace.
    expect(hasButton(KEEP)).toBe(false)
    expect(hasButton(ERASE)).toBe(false)
  })

  it('emits confirm — never bank or erase — from the single sign-out button', async () => {
    const wrapper = await mount({ mode: 'cloud' })
    button('Sign out').click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.emitted('bank')).toBeUndefined()
    expect(wrapper.emitted('erase')).toBeUndefined()
  })

  it('cancel closes without signing anything out', async () => {
    const wrapper = await mount({ mode: 'cloud' })
    button('Cancel').click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })
})

describe('SignOutModal — privacy mode', () => {
  it('leads with the bank-first option and describes both outcomes', async () => {
    await mount()
    expect(text()).toContain('Privacy mode keeps your work on this device only')
    expect(text()).toContain('Sign out and erase from this device')
    expect(hasButton(KEEP)).toBe(true)
    expect(hasButton(ERASE)).toBe(true)
  })

  it('emits bank from the safe option, with no second confirm in the way', async () => {
    const wrapper = await mount()
    button(KEEP).click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('bank')).toHaveLength(1)
    expect(wrapper.emitted('erase')).toBeUndefined()
  })

  it('asks a second time before erasing, and only then emits erase', async () => {
    const wrapper = await mount()
    button(ERASE).click()
    await wrapper.vm.$nextTick()

    // Step 2: the warning replaced the choice, and nothing has been erased yet.
    expect(text()).toContain('Erase everything from this device?')
    expect(text()).toContain('this device holds the only copy')
    expect(wrapper.emitted('erase')).toBeUndefined()
    expect(hasButton(KEEP)).toBe(false)

    button('Erase and sign out').click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('erase')).toHaveLength(1)
  })

  it('Back walks out of the armed erase without erasing', async () => {
    const wrapper = await mount()
    button(ERASE).click()
    await wrapper.vm.$nextTick()
    button('Back').click()
    await wrapper.vm.$nextTick()

    expect(hasButton(KEEP)).toBe(true)
    expect(text()).not.toContain('Erase everything from this device?')
    expect(wrapper.emitted('erase')).toBeUndefined()
  })

  it('re-opening always starts back at the choice step', async () => {
    const wrapper = await mount()
    button(ERASE).click()
    await wrapper.vm.$nextTick()
    expect(text()).toContain('Erase everything from this device?')

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await wrapper.vm.$nextTick()

    expect(hasButton(KEEP)).toBe(true)
    expect(text()).not.toContain('Erase everything from this device?')
  })

  it('locks both choices while the parent is working', async () => {
    await mount({ busy: true })
    expect(button(KEEP).disabled).toBe(true)
    expect(button(ERASE).disabled).toBe(true)
  })

  it('cancel closes the modal without picking either outcome', async () => {
    const wrapper = await mount()
    button('Cancel').click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
    expect(wrapper.emitted('bank')).toBeUndefined()
    expect(wrapper.emitted('erase')).toBeUndefined()
  })
})
