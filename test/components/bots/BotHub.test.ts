import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotHub from '~/components/bots/BotHub.vue'
import { emptyBuilder } from '~/bots/builder'

describe('BotHub', () => {
  it('renders the seven workflow nodes, the connector edges and the glowing center', async () => {
    const wrapper = await mountSuspended(BotHub, { props: { builder: emptyBuilder() } })
    // center bot + source · trigger · 4 outputs
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(7)
    // 6 edges: source→bot, trigger→bot, bot→notify, bot→bus, bot→webhook, bot→db
    expect(wrapper.findAll('line')).toHaveLength(6)
    // the big glowing center entity (its own treatment, not a plain orbit dot)
    expect(wrapper.find('.center-dot').exists()).toBe(true)
  })

  it('lights up the active path — inputs + the chosen delivery', async () => {
    // Default delivery is notify: source, trigger, out-notify are the lit orbit nodes.
    const wrapper = await mountSuspended(BotHub, { props: { builder: emptyBuilder() } })
    expect(wrapper.findAll('.node-dot--on')).toHaveLength(3)
    // 3 flowing connectors: the two inputs + the notify output.
    expect(wrapper.findAll('line.flow')).toHaveLength(3)
  })

  it('moves the lit output when delivery changes', async () => {
    const wrapper = await mountSuspended(BotHub, { props: { builder: emptyBuilder() } })
    await wrapper.setProps({ builder: { ...emptyBuilder(), delivery: ['bus'] } })
    // Still three lit orbit nodes and three flows, just routed to Widgets now.
    expect(wrapper.findAll('.node-dot--on')).toHaveLength(3)
    expect(wrapper.findAll('line.flow')).toHaveLength(3)
  })

  it('lights BOTH outputs when a bot fans to a set', async () => {
    const wrapper = await mountSuspended(BotHub, { props: { builder: { ...emptyBuilder(), delivery: ['notify', 'bus'] } } })
    // source, trigger, out-notify, out-bus = four lit orbit nodes...
    expect(wrapper.findAll('.node-dot--on')).toHaveLength(4)
    // ...and four flowing connectors (two inputs + two outputs).
    expect(wrapper.findAll('line.flow')).toHaveLength(4)
  })

  it('emits select with the node id when an orbit node is clicked', async () => {
    const wrapper = await mountSuspended(BotHub, { props: { builder: emptyBuilder() } })
    await wrapper.get('button[aria-label="Source"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['source'])
  })

  it('emits select processor when the center bot is clicked', async () => {
    const wrapper = await mountSuspended(BotHub, { props: { builder: emptyBuilder() } })
    await wrapper.get('.center-node').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['processor'])
  })
})
