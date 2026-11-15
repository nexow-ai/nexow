// The OAuth row on the auth modal. Its one piece of intelligence is memory:
// the provider you signed in with last floats to the front and wears a "Last
// used" badge, so returning users don't have to hunt. Everything else it
// promises is gating — which providers a surface enables, and that a sign-in in
// flight locks the whole row while spinning only on the button that started it.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AccountOAuthProviders from '~/components/account/AccountOAuthProviders.vue'
import type { OAuthProviderId } from '~/composables/account/useLastOAuthProvider'

/** The persisted key behind useLastOAuthProvider(). */
const LAST_KEY = 'nexow-last-oauth-provider'

function setLastUsed(value: string | null) {
  useState<string | null>(LAST_KEY, () => null).value = value
}

const mount = (props: {
  enabled?: OAuthProviderId[]
  loading?: boolean
  loadingProvider?: OAuthProviderId | null
} = {}) => mountSuspended(AccountOAuthProviders, { props })

beforeEach(() => {
  setLastUsed(null)
})

describe('AccountOAuthProviders', () => {
  it('offers all three providers in declaration order when nothing is remembered', async () => {
    const wrapper = await mount()
    expect(wrapper.findAll('button').map((b) => b.attributes('aria-label')))
      .toEqual(['Google', 'Apple', 'GitHub'])
    expect(wrapper.text()).not.toContain('Last used')
  })

  it('renders only the providers a surface enables, keeping their order', async () => {
    const wrapper = await mount({ enabled: ['github', 'google'] })
    expect(wrapper.findAll('button').map((b) => b.attributes('aria-label')))
      .toEqual(['Google', 'GitHub'])
  })

  it('floats the last-used provider to the front and badges it', async () => {
    setLastUsed('github')
    const wrapper = await mount()
    const labels = wrapper.findAll('button').map((b) => b.attributes('aria-label'))
    expect(labels[0]).toBe('GitHub')
    expect(labels).toHaveLength(3)

    // The badge belongs to that button alone.
    const first = wrapper.findAll('button')[0]!
    expect(first.text()).toContain('Last used')
    // Its badge participates in layout instead of overlapping a neighboring
    // field, and assistive technology can associate it with the chosen provider.
    const badge = first.find('.oauth-last-used')
    expect(first.attributes('aria-describedby')).toBe(badge.attributes('id'))
    expect(badge.classes()).not.toContain('absolute')
    expect(wrapper.findAll('button')[1]!.text()).not.toContain('Last used')
  })

  it('leaves the row alone when the last sign-in was email, not an OAuth provider', async () => {
    // 'email' is a valid AuthMethodId but matches no button — it must not badge
    // or reorder anything.
    setLastUsed('email')
    const wrapper = await mount()
    expect(wrapper.findAll('button').map((b) => b.attributes('aria-label')))
      .toEqual(['Google', 'Apple', 'GitHub'])
    expect(wrapper.text()).not.toContain('Last used')
  })

  it('ignores a stored value that is not a known sign-in method', async () => {
    setLastUsed('facebook')
    const wrapper = await mount()
    expect(wrapper.findAll('button').map((b) => b.attributes('aria-label')))
      .toEqual(['Google', 'Apple', 'GitHub'])
    expect(wrapper.text()).not.toContain('Last used')
  })

  it('emits the provider that was clicked', async () => {
    const wrapper = await mount()
    await wrapper.findAll('button')[1]!.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['apple']])
  })

  it('keeps desktop shortcuts grouped separately from the provider label', async () => {
    const wrapper = await mount()
    // UKbd is globally stubbed to a passthrough, so its `value` lands as an attr.
    expect(wrapper.find('[value="G"]').exists()).toBe(true)
    expect(wrapper.find('[value="A"]').exists()).toBe(true)
    expect(wrapper.find('[value="H"]').exists()).toBe(true)
    expect(wrapper.findAll('.auth-keyboard-hint')).toHaveLength(3)
    expect(wrapper.findAll('.auth-keyboard-hint').every(hint => hint.attributes('aria-hidden') === 'true')).toBe(true)
  })

  it('locks the whole row while a sign-in is in flight, spinning only on its own button', async () => {
    const wrapper = await mount({ loading: true, loadingProvider: 'apple' })
    const all = wrapper.findAll('button')
    expect(all.every((b) => b.attributes('disabled') !== undefined)).toBe(true)

    const apple = all.find((b) => b.attributes('aria-label') === 'Apple')!
    const google = all.find((b) => b.attributes('aria-label') === 'Google')!
    expect(apple.find('[name="i-lucide-loader-circle"]').exists()).toBe(true)
    expect(google.find('[name="i-lucide-loader-circle"]').exists()).toBe(false)
    expect(apple.attributes('aria-busy')).toBe('true')
    expect(apple.find('.oauth-provider-label').text()).toBe('Apple')
  })

  it('shows no spinner at all when nothing is loading', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[name="i-lucide-loader-circle"]').exists()).toBe(false)
    expect(wrapper.findAll('button').every((b) => b.attributes('disabled') === undefined)).toBe(true)
  })
})
