// The signed-out wall's ambient pitch. This layer has one job that nothing else
// checks: put every benefit somewhere, in the MARGINS around the centred auth
// modal. A benefit whose key is missing from the position table is dropped
// silently by the flatMap, so the pitch quietly loses a card; and a card that
// lands on the wrong side would sit under the modal, which is the exact bug the
// header comment says this component was written to fix.
//
// So these cases pin: every benefit gets a slot, the left/right split, the live
// vs "Soon" badge each benefit's status earns, and the per-card accent/drift
// variables the CSS reads.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import SignInBenefitsFloat from '~/components/account/SignInBenefitsFloat.vue'
import { BENEFITS } from '~/components/account/benefits'

const mount = (): Promise<VueWrapper> => mountSuspended(SignInBenefitsFloat) as Promise<VueWrapper>

describe('AccountSignInBenefitsFloat', () => {
  it('gives every benefit a floating card — none is silently dropped', async () => {
    const wrapper = await mount()
    expect(wrapper.findAll('.float-card')).toHaveLength(BENEFITS.length)
  })

  it('splits the cards into the left and right margins around the modal', async () => {
    const wrapper = await mount()
    const left = wrapper.findAll('.float-slot--left')
    const right = wrapper.findAll('.float-slot--right')
    expect(left).toHaveLength(3)
    expect(right).toHaveLength(4)
    expect(left.length + right.length).toBe(BENEFITS.length)
    // Every slot is anchored somewhere down the viewport, never stacked at 0.
    for (const slot of [...left, ...right]) {
      expect((slot.element as HTMLElement).style.top).toMatch(/%$/)
    }
  })

  it('renders each benefit’s real English copy, not the i18n key', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('Sync every device')
    expect(text).toContain('10,000 free AI credits')
    expect(text).toContain('Publish & follow strategies')
    expect(text).not.toContain('account.benefits.items')
  })

  it('badges shipped features Live and the roadmap Soon', async () => {
    const wrapper = await mount()
    const live = BENEFITS.filter((b) => b.status === 'live').length
    const soon = BENEFITS.length - live
    expect(wrapper.findAll('.status-badge--live')).toHaveLength(live)
    expect(wrapper.findAll('.status-badge--soon')).toHaveLength(soon)
    // The live badge is the one carrying a screen-reader label.
    expect(wrapper.find('.status-badge--live').attributes('aria-label')).toBe('Live')
  })

  it('highlights exactly one featured card', async () => {
    const wrapper = await mount()
    const featured = BENEFITS.filter((b) => b.featured)
    expect(featured).toHaveLength(1)
    expect(wrapper.findAll('.float-card--featured')).toHaveLength(1)
  })

  it('drives each card with its own accent, duration and rotation so nothing bobs in lockstep', async () => {
    const wrapper = await mount()
    const cards = wrapper.findAll('.float-card')
    const accents = cards.map((c) => (c.element as HTMLElement).style.getPropertyValue('--a'))
    for (const b of BENEFITS) expect(accents).toContain(b.accent)

    const durations = new Set(cards.map((c) => (c.element as HTMLElement).style.getPropertyValue('--dur')))
    expect(durations.size).toBeGreaterThan(1)

    // Left cards tilt one way, right cards the other.
    const leftCard = wrapper.find('.float-slot--left .float-card').element as HTMLElement
    const rightCard = wrapper.find('.float-slot--right .float-card').element as HTMLElement
    expect(leftCard.style.getPropertyValue('--rot')).toBe('0.6deg')
    expect(rightCard.style.getPropertyValue('--rot')).toBe('-0.6deg')
  })

  it('staggers the entrance and enters each card from its own edge', async () => {
    const wrapper = await mount()
    const slots = wrapper.findAll('.float-slot')
    const delays = slots.map((s) => (s.element as HTMLElement).style.animationDelay)
    expect(delays[0]).toBe('0ms')
    expect(new Set(delays).size).toBe(slots.length)

    const left = wrapper.find('.float-slot--left').element as HTMLElement
    const right = wrapper.find('.float-slot--right').element as HTMLElement
    expect(left.style.getPropertyValue('--from-x')).toBe('-22px')
    expect(right.style.getPropertyValue('--from-x')).toBe('22px')
  })

  it('hides the whole layer below lg, where the modal fills the viewport', async () => {
    const wrapper = await mount()
    const root = wrapper.find('.benefits-float')
    expect(root.classes()).toContain('hidden')
    expect(root.classes()).toContain('lg:block')
    // It must never eat clicks meant for the auth form behind it.
    expect(root.classes()).toContain('pointer-events-none')
  })
})
