// The shared @handle input. It is deliberately smart: it lowercases as you type,
// validates the format locally before it will spend a network round-trip, and
// reports availability upward via `update:status` so the sign-up form and the
// profile editor can gate their submit buttons on it. These tests cover the
// states a parent gates on — idle / invalid / checking / available / taken /
// error — plus the `ignore` escape hatch that stops the profile editor from
// flagging your own current handle as taken.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import UsernameField from '~/components/account/UsernameField.vue'
import type { UsernameStatus } from '~/composables/account/useUsername'

const checkUsername = vi.fn(async (_username: string): Promise<{ available: boolean }> => ({
  available: true
}))

mockNuxtImport('useAuth', () => () => ({ checkUsername }))

const mount = (props: {
  modelValue?: string
  hideIdleMessage?: boolean
  ignore?: () => string | null | undefined
} = {}) => mountSuspended(UsernameField, { props: { modelValue: '', ...props } })

/** The statuses this field has reported to its parent, in order. */
function statuses(wrapper: { emitted: (e: string) => unknown[][] | undefined }): UsernameStatus[] {
  return (wrapper.emitted('update:status') ?? []).map((args) => args[0] as UsernameStatus)
}

beforeEach(() => {
  checkUsername.mockReset()
  checkUsername.mockImplementation(async () => ({ available: true }))
})

describe('UsernameField — local validation', () => {
  it('starts neutral: the rules as a hint, and an idle status for the parent', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('3–24 characters')
    expect(statuses(wrapper)[0]).toEqual({ state: 'idle' })
    expect(checkUsername).not.toHaveBeenCalled()
  })

  it('lowercases what the user types before handing it to the parent', async () => {
    const wrapper = await mount()
    await wrapper.find('input').setValue('AdaLovelace')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['adalovelace'])
  })

  it('rejects a too-short handle without touching the network', async () => {
    const wrapper = await mount({ modelValue: 'ab' })
    expect(wrapper.text()).toContain('Use at least 3 characters.')
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'invalid', reason: 'short' })
    expect(checkUsername).not.toHaveBeenCalled()
  })

  it('rejects a too-long handle', async () => {
    const wrapper = await mount({ modelValue: 'a'.repeat(25) })
    expect(wrapper.text()).toContain('Use at most 24 characters.')
    expect(checkUsername).not.toHaveBeenCalled()
  })

  it('rejects illegal characters and rings the input', async () => {
    const wrapper = await mount()
    await wrapper.find('input').setValue('ada!lovelace')
    expect(wrapper.text()).toContain('Only lowercase letters, numbers and _')
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'invalid', reason: 'charset' })
    expect(checkUsername).not.toHaveBeenCalled()
  })

  it('treats the caller\'s own current handle as nothing to check', async () => {
    const wrapper = await mount({ modelValue: 'ada', ignore: () => 'Ada' })
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'idle' })
    expect(wrapper.text()).toContain('3–24 characters')
    expect(checkUsername).not.toHaveBeenCalled()
  })

  it('hides the neutral hint line when the parent asked it to', async () => {
    const wrapper = await mount({ hideIdleMessage: true })
    expect(wrapper.find('p').exists()).toBe(false)
  })
})

describe('UsernameField — availability', () => {
  it('says it is checking, then that the handle is free', async () => {
    const wrapper = await mount({ modelValue: 'ada' })
    expect(wrapper.text()).toContain('Checking availability…')
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'checking' })

    await vi.waitFor(
      () => expect(wrapper.text()).toContain('That username is available.'),
      { timeout: 3000 }
    )
    expect(checkUsername).toHaveBeenCalledWith('ada')
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'available' })
    expect(wrapper.find('[name="i-lucide-check"]').exists()).toBe(true)
  })

  it('reports a taken handle so the parent can block submit', async () => {
    checkUsername.mockImplementation(async () => ({ available: false }))
    const wrapper = await mount({ modelValue: 'ada' })
    await vi.waitFor(
      () => expect(wrapper.text()).toContain('That username is already taken.'),
      { timeout: 3000 }
    )
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'taken' })
    expect(wrapper.find('[name="i-lucide-x"]').exists()).toBe(true)
  })

  it('surfaces a failed lookup as an error rather than a false "available"', async () => {
    checkUsername.mockImplementation(async () => {
      throw new Error('offline')
    })
    const wrapper = await mount({ modelValue: 'ada' })
    await vi.waitFor(
      () => expect(wrapper.text()).toContain("Couldn't check that username. Try again."),
      { timeout: 3000 }
    )
    expect(statuses(wrapper).at(-1)).toEqual({ state: 'error' })
  })

  it('debounces: fast typing only ever looks up the final handle', async () => {
    const wrapper = await mount()
    const input = wrapper.find('input')
    await input.setValue('ada')
    await input.setValue('adal')
    await input.setValue('adalovelace')

    await vi.waitFor(
      () => expect(wrapper.text()).toContain('That username is available.'),
      { timeout: 3000 }
    )
    expect(checkUsername).toHaveBeenCalledTimes(1)
    expect(checkUsername).toHaveBeenCalledWith('adalovelace')
  })

  it('follows a value the parent pushes down', async () => {
    const wrapper = await mount({ modelValue: 'ada' })
    await wrapper.setProps({ modelValue: 'ab' })
    expect(wrapper.text()).toContain('Use at least 3 characters.')
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('ab')
  })
})
