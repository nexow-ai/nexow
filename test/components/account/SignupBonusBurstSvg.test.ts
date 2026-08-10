// The celebration mark behind the signup-bonus modal. Decorative, but it must
// stay quiet when celebrating is off / reduced-motion, and keep the gift + coin
// motifs that make the modal read as a credit unlock rather than a badge.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SignupBonusBurstSvg from '~/components/account/SignupBonusBurstSvg.vue'

const mount = (props: { celebrating?: boolean } = {}) =>
  mountSuspended(SignupBonusBurstSvg, { props })

describe('AccountSignupBonusBurstSvg', () => {
  it('defaults to a live gift/coin burst', async () => {
    const wrapper = await mount()
    const svg = wrapper.find('svg')
    expect(svg.classes()).toContain('bonus-burst--live')
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(wrapper.find('.gift').exists()).toBe(true)
    expect(wrapper.find('.stamp').exists()).toBe(true)
    expect(wrapper.findAll('.spark').length).toBeGreaterThan(0)
  })

  it('drops sparks when it is showing rather than celebrating', async () => {
    const wrapper = await mount({ celebrating: false })
    expect(wrapper.find('svg').classes()).not.toContain('bonus-burst--live')
    expect(wrapper.findAll('.spark')).toHaveLength(0)
    // Gift + coin still render — only the party stops.
    expect(wrapper.find('.gift').exists()).toBe(true)
    expect(wrapper.find('.stamp').exists()).toBe(true)
  })
})
