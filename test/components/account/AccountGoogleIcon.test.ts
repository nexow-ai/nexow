// The Google "G" used on the sign-in button. It is pure markup, but the one thing
// it promises is that it stays the OFFICIAL mark: four brand-coloured wedges on a
// 24x24 canvas, decorative (aria-hidden) because the button already says "Google".

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AccountGoogleIcon from '~/components/account/AccountGoogleIcon.vue'

describe('AccountGoogleIcon', () => {
  it('draws the four-colour Google mark as a decorative 24x24 svg', async () => {
    const wrapper = await mountSuspended(AccountGoogleIcon)
    const svg = wrapper.find('svg')
    expect(svg.exists()).toBe(true)
    expect(svg.element.getAttribute('viewBox')).toBe('0 0 24 24')
    // Decorative: the label lives on the button that hosts it.
    expect(svg.attributes('aria-hidden')).toBe('true')

    const fills = wrapper.findAll('path').map((p) => p.attributes('fill'))
    expect(fills).toEqual(['#4285F4', '#34A853', '#FBBC05', '#EA4335'])
  })
})
