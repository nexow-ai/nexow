import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsRepublishOverlay from '~/components/widgets/RepublishOverlay.vue'

const EN = JSON.parse(
  readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')
).widget.republish as {
  title: string
  marketplace: string
  community: string
  dismiss: string
}

describe('WidgetsRepublishOverlay', () => {
  it('offers marketplace and community actions when both apply', async () => {
    const wrapper = await mountSuspended(WidgetsRepublishOverlay, {
      props: { hasMarketplace: true, hasCommunity: true }
    })
    expect(wrapper.text()).toContain(EN.title)
    expect(wrapper.text()).toContain(EN.marketplace)
    expect(wrapper.text()).toContain(EN.community)
    expect(wrapper.text()).toContain(EN.dismiss)
  })

  it('hides the marketplace action when the widget was never listed', async () => {
    const wrapper = await mountSuspended(WidgetsRepublishOverlay, {
      props: { hasMarketplace: false, hasCommunity: true }
    })
    expect(wrapper.text()).not.toContain(EN.marketplace)
    expect(wrapper.text()).toContain(EN.community)
  })

  it('emits the matching action', async () => {
    const wrapper = await mountSuspended(WidgetsRepublishOverlay, {
      props: { hasMarketplace: true, hasCommunity: true }
    })
    await wrapper.findAll('button').find((b) => b.text().includes(EN.marketplace))!.trigger('click')
    await wrapper.findAll('button').find((b) => b.text().includes(EN.community))!.trigger('click')
    await wrapper.findAll('button').find((b) => b.text() === EN.dismiss)!.trigger('click')
    expect(wrapper.emitted('marketplace')).toHaveLength(1)
    expect(wrapper.emitted('community')).toHaveLength(1)
    expect(wrapper.emitted('dismiss')).toHaveLength(1)
  })
})
