// The password input every step of the auth modal shares. It promises three
// things: it forwards what the user types straight back out (it holds no state of
// its own), it starts MASKED, and the eye toggle is the only thing that unmasks
// it — with a label that says which way it is about to go, because a reveal
// control that lies about its direction is how passwords end up on a shared
// screen.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PasswordField from '~/components/account/PasswordField.vue'

function toggleOf(wrapper: VueWrapper) {
  const button = wrapper.find('button')
  expect(button.exists()).toBe(true)
  return button
}

describe('AccountPasswordField', () => {
  it('starts masked and renders the value it was given', async () => {
    const wrapper = await mountSuspended(PasswordField, { props: { modelValue: 'hunter2' } })
    const input = wrapper.find('input')
    expect(input.attributes('type')).toBe('password')
    expect((input.element as HTMLInputElement).value).toBe('hunter2')
  })

  it('defaults autocomplete to current-password and forwards the overrides', async () => {
    const fallback = await mountSuspended(PasswordField, { props: { modelValue: '' } })
    expect(fallback.find('input').attributes('autocomplete')).toBe('current-password')

    const signUp = await mountSuspended(PasswordField, {
      props: { modelValue: '', autocomplete: 'new-password', placeholder: 'At least 8 characters' }
    })
    const input = signUp.find('input')
    expect(input.attributes('autocomplete')).toBe('new-password')
    expect(input.attributes('placeholder')).toBe('At least 8 characters')
  })

  it('emits every keystroke as a string and renders the value from the parent', async () => {
    const wrapper = await mountSuspended(PasswordField, { props: { modelValue: '' } })
    await wrapper.find('input').setValue('s3cret')
    expect(wrapper.emitted('update:modelValue')).toEqual([['s3cret']])

    // The field is controlled: what it shows is whatever the parent hands back.
    await wrapper.setProps({ modelValue: 'from-parent' })
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('from-parent')
  })

  it('the eye toggle unmasks, and its label names the NEXT action', async () => {
    const wrapper = await mountSuspended(PasswordField, { props: { modelValue: 'hunter2' } })
    const toggle = toggleOf(wrapper)
    expect(toggle.attributes('aria-label')).toBe('Show password')

    await toggle.trigger('click')
    expect(wrapper.find('input').attributes('type')).toBe('text')
    expect(toggleOf(wrapper).attributes('aria-label')).toBe('Hide password')

    await toggleOf(wrapper).trigger('click')
    expect(wrapper.find('input').attributes('type')).toBe('password')
    expect(toggleOf(wrapper).attributes('aria-label')).toBe('Show password')
  })

  it('keeps the reveal toggle out of the tab order', async () => {
    // Tabbing out of a password field should reach the submit button, not an
    // eye icon — the toggle is a pointer affordance.
    const wrapper = await mountSuspended(PasswordField, { props: { modelValue: '' } })
    expect(toggleOf(wrapper).attributes('tabindex')).toBe('-1')
  })
})
