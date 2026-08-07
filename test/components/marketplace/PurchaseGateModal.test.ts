import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PurchaseGateModal from '~/components/marketplace/PurchaseGateModal.vue'

const stubs = {
  UiModal: {
    template: '<div><h2>{{ title }}</h2><p>{{ description }}</p><slot name="body" /><slot name="footer" /></div>',
    props: ['open', 'title', 'description']
  },
  UiSolanaMark: true,
  UIcon: true,
  UButton: {
    props: ['label', 'icon', 'color', 'variant'],
    emits: ['click'],
    template: '<button type="button" @click="$emit(\'click\')">{{ label }}</button>'
  }
}

describe('MarketplacePurchaseGateModal', () => {
  it('explains Phantom, USDC, signing, and finality before checkout', async () => {
    const wrapper = await mountSuspended(PurchaseGateModal, {
      props: {
        open: true,
        kind: 'widget',
        title: 'BTC desk',
        seller: 'Ada',
        priceUsdc: 12,
        intent: 'canvas'
      },
      global: { stubs }
    })

    expect(wrapper.text()).toContain('This listing isn’t free')
    expect(wrapper.text()).toContain('BTC desk')
    expect(wrapper.text()).toContain('Connect Phantom')
    expect(wrapper.text()).toContain('12 USDC')
    expect(wrapper.text()).toContain('Sign the transfer')
    expect(wrapper.text()).toContain('Payments are final')
    expect(wrapper.text()).toContain('Fork this into your workspace')
  })

  it('continues into checkout when the buyer accepts', async () => {
    const wrapper = await mountSuspended(PurchaseGateModal, {
      props: {
        open: true,
        kind: 'widget',
        title: 'BTC desk',
        seller: 'Ada',
        priceUsdc: 12,
        intent: 'library'
      },
      global: { stubs }
    })

    await wrapper.findAll('button').find((b) => b.text().includes('Continue to pay'))!.trigger('click')
    expect(wrapper.emitted('continue')).toHaveLength(1)
  })
})
