// The signed-out pitch inside the 320px Account panel. It is the only thing a
// visitor sees where the workspace would be, so what matters is that it makes the
// full promise and makes it honestly: every benefit listed, the roadmap ones
// clearly marked "Soon" rather than passed off as shipped, and a CTA that
// actually opens the auth modal (a dead "Create free account" button on the one
// screen whose entire job is sign-up is the worst possible failure here).
//
// The two props exist for the surfaces that embed it — `compact` for tight
// panels, `showCta: false` where a sign-in control already sits below — so both
// are pinned too.

import { describe, it, expect, beforeEach, beforeAll } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import SignInBenefits from '~/components/account/SignInBenefits.vue'
import { BENEFITS } from '~/components/account/benefits'
import { useAuthModal } from '~/composables/account/useAuthModal'

// No internal state, so each prop shape needs exactly one mount. They are taken
// in beforeAll because a Nuxt-env mount costs ~20s — remounting per assertion
// buys nothing but wall-clock.
let wrapper: VueWrapper
let bare: VueWrapper
let compact: VueWrapper

beforeAll(async () => {
  wrapper = (await mountSuspended(SignInBenefits)) as VueWrapper
  bare = (await mountSuspended(SignInBenefits, { props: { showCta: false } })) as VueWrapper
  compact = (await mountSuspended(SignInBenefits, { props: { compact: true } })) as VueWrapper
})

beforeEach(() => {
  // The auth modal is a module singleton shared with every other surface.
  useAuthModal().closeAuth()
})

describe('AccountSignInBenefits — the pitch', () => {
  it('leads with the headline offer', () => {
    expect(wrapper.text()).toContain('Unlock the full Nexow')
    expect(wrapper.text()).toContain('Create a free account and get:')
  })

  it('lists every benefit with its title and description', () => {
    expect(wrapper.findAll('.b-tile')).toHaveLength(BENEFITS.length)
    const text = wrapper.text()
    expect(text).toContain('Sync every device')
    expect(text).toContain('Worldwide community')
    expect(text).toContain('Earn XP & rewards')
    // …and the supporting line, not just the heading.
    expect(text).toContain('no API key of your own needed')
    expect(text).not.toContain('account.benefits.items')
  })

  it('does not pass roadmap features off as shipped', () => {
    const live = BENEFITS.filter((b) => b.status === 'live')
    const soon = BENEFITS.filter((b) => b.status === 'soon')
    expect(soon.length).toBeGreaterThan(0)
    expect(wrapper.findAll('.status-badge--live')).toHaveLength(live.length)
    expect(wrapper.findAll('.status-badge--soon')).toHaveLength(soon.length)
    expect(wrapper.find('.status-badge--live').attributes('aria-label')).toBe('Live')
    expect(wrapper.find('.status-badge--soon').text()).toBe('Soon')
  })

  it('tints each tile with its own accent and staggers the entrance', () => {
    const tiles = wrapper.findAll('.b-tile')
    const accents = tiles.map((t) => (t.element as HTMLElement).style.getPropertyValue('--a'))
    for (const b of BENEFITS) expect(accents).toContain(b.accent)
    const delays = tiles.map((t) => (t.element as HTMLElement).style.animationDelay)
    expect(delays[0]).toBe('0ms')
    expect(new Set(delays).size).toBe(tiles.length)
  })
})

describe('AccountSignInBenefits — the call to action', () => {
  it('shows the CTA with its reassurance line by default', () => {
    expect(wrapper.find('.cta-card').exists()).toBe(true)
    expect(wrapper.text()).toContain('Create free account')
    expect(wrapper.text()).toContain('Free · no credit card · 30 seconds')
  })

  it('opens the auth modal at the email step when the CTA is pressed', async () => {
    const auth = useAuthModal()
    expect(auth.open.value).toBe(false)

    const cta = wrapper.findAll('button').find((b) => b.text().includes('Create free account'))
    expect(cta).toBeTruthy()
    await cta!.trigger('click')

    expect(auth.open.value).toBe(true)
    expect(auth.step.value).toBe('email')
  })

  it('drops the CTA where the host surface already has a sign-in control', () => {
    expect(bare.find('.cta-card').exists()).toBe(false)
    expect(bare.text()).not.toContain('Create free account')
    // The benefits themselves are still there — only the CTA is dropped.
    expect(bare.findAll('.b-tile')).toHaveLength(BENEFITS.length)
  })
})

describe('AccountSignInBenefits — density', () => {
  it('tightens its own padding in compact mode', () => {
    const root = compact.find('.sign-in-benefits')
    expect(root.classes()).toContain('gap-3')
    expect(root.classes()).toContain('p-2.5')
    expect(root.classes()).not.toContain('gap-4')

    // The default is the roomier pair.
    const roomy = wrapper.find('.sign-in-benefits')
    expect(roomy.classes()).toContain('gap-4')
    expect(roomy.classes()).toContain('p-3.5')
  })
})
