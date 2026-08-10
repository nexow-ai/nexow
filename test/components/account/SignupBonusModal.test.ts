// Post-onboarding signup-bonus modal: shows the advertised grant, refreshes the
// balance on open, and acknowledges (once-per-account) on dismiss.
//
// The modal body is TELEPORTED to document.body by UiModal, so assertions query
// the document, not the wrapper (same pattern as BuyCreditsModal).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import SignupBonusModal from '~/components/account/SignupBonusModal.vue'
import { SIGNUP_BONUS_CREDITS } from '~/billing/plans'

const open = ref(false)
const seen = ref(false)
const offer = vi.fn()
const acknowledge = vi.fn(() => {
  seen.value = true
  open.value = false
})

const load = vi.fn(async () => {})
const available = ref(100_000)
const loaded = ref(true)

mockNuxtImport('useSignupBonus', () => () => ({
  seen,
  open,
  amount: SIGNUP_BONUS_CREDITS,
  offer,
  acknowledge
}))

mockNuxtImport('useCredits', () => () => ({
  available,
  loaded,
  load,
  balance: available,
  held: ref(0),
  plan: ref('free'),
  status: ref(null),
  periodEnd: ref(null),
  cancelAtPeriodEnd: ref(false),
  refresh: vi.fn(),
  reset: vi.fn()
}))

const bodyText = (): string => document.body.textContent ?? ''
const bodyButton = (text: string): HTMLButtonElement | undefined =>
  ([...document.body.querySelectorAll('button')] as HTMLButtonElement[])
    .find((b) => (b.textContent ?? '').includes(text))

let wrapper: VueWrapper | null = null

beforeEach(() => {
  open.value = false
  seen.value = false
  available.value = 100_000
  loaded.value = true
  offer.mockClear()
  acknowledge.mockClear()
  load.mockClear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('AccountSignupBonusModal', () => {
  it('stays closed until offered, then celebrates the grant amount', async () => {
    wrapper = (await mountSuspended(SignupBonusModal)) as VueWrapper
    expect(bodyText()).not.toContain('Welcome bonus unlocked')

    open.value = true
    await wrapper.vm.$nextTick()
    await vi.waitFor(() => {
      if (!bodyText().includes('Welcome bonus unlocked')) {
        throw new Error('modal body not teleported yet')
      }
    })

    // Opening refreshes the live balance.
    expect(load).toHaveBeenCalled()

    const text = bodyText()
    expect(text).toContain('100,000')
    expect(text).toContain('FREE CREDITS')
    expect(bodyButton('Start building')).toBeTruthy()
  })

  it('acknowledges on dismiss so the celebration never replays', async () => {
    open.value = true
    wrapper = (await mountSuspended(SignupBonusModal)) as VueWrapper
    await vi.waitFor(() => {
      if (!bodyButton('Start building')) throw new Error('cta not teleported yet')
    })

    bodyButton('Start building')!.click()
    await wrapper.vm.$nextTick()
    expect(acknowledge).toHaveBeenCalledTimes(1)
  })
})
