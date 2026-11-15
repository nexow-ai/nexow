// The Links tab's animated header: a live graph when there's something wired,
// three faint example nodes when there isn't. Purely decorative — aria-hidden.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksRadialArt from '~/components/links/LinksRadialArt.vue'
import { WIRING_CENTER_ID } from '~/utils/links/wiringGraph'

describe('LinksRadialArt', () => {
  it('shows three faint placeholder nodes when nothing is wired yet', async () => {
    const wrapper = await mountSuspended(LinksRadialArt, { props: { nodes: [] } })

    expect(wrapper.findAll('.node--placeholder')).toHaveLength(3)
    expect(wrapper.findAll('.node')).toHaveLength(3)
  })

  it('renders one node and one connector path per wired item', async () => {
    const nodes = [
      { id: 'l1', kind: 'widget' as const, label: 'Chart' },
      { id: 'a1', kind: 'bot' as const, label: 'Price Alert' },
      { id: 'a2', kind: 'agent' as const, label: 'Research', accent: '#ff5500' }
    ]
    const wrapper = await mountSuspended(LinksRadialArt, { props: { nodes } })

    expect(wrapper.findAll('.node--placeholder')).toHaveLength(0)
    expect(wrapper.findAll('.node')).toHaveLength(3)
    expect(wrapper.find('svg').findAll('path.flow-line')).toHaveLength(3)
    expect(wrapper.text()).toContain('Chart')
    expect(wrapper.text()).toContain('Price Alert')
  })

  it('paints widgets square and sources as circular chips', async () => {
    const wrapper = await mountSuspended(LinksRadialArt, {
      props: {
        nodes: [
          { id: 'l1', kind: 'widget' as const, label: 'Chart' },
          { id: 'c1', kind: 'connection' as const, label: 'OANDA', logoUrl: '/oanda.svg', detail: 'Connection' }
        ]
      }
    })

    const dots = wrapper.findAll('.node-dot')
    expect(dots[0]!.classes()).toContain('node-dot--square')
    expect(dots[0]!.classes()).toContain('rounded-md')
    expect(dots[1]!.classes()).toContain('rounded-full')
    expect(dots[1]!.classes()).not.toContain('node-dot--square')
    expect(wrapper.find('img[alt="OANDA"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Connection')
  })

  it('draws neighbour-to-neighbour chords on top of the hub spokes', async () => {
    const nodes = [
      { id: 'l1', kind: 'widget' as const, label: 'Chart' },
      { id: 'l2', kind: 'widget' as const, label: 'Tape' },
      { id: 'c1', kind: 'connection' as const, label: 'OANDA', logoUrl: '/oanda.svg' }
    ]
    const wrapper = await mountSuspended(LinksRadialArt, {
      props: {
        nodes,
        edges: [
          { from: WIRING_CENTER_ID, to: 'l1' },
          { from: WIRING_CENTER_ID, to: 'l2' },
          { from: WIRING_CENTER_ID, to: 'c1' },
          { from: 'l1', to: 'l2', bidirectional: true }
        ]
      }
    })

    expect(wrapper.find('svg').findAll('path.flow-line')).toHaveLength(4)
  })

  it('keeps the artwork decorative while navigation controls remain accessible', async () => {
    const wrapper = await mountSuspended(LinksRadialArt, { props: { nodes: [] } })

    expect(wrapper.attributes('aria-hidden')).toBeUndefined()
    expect(wrapper.find('[aria-hidden="true"]').exists()).toBe(true)
    const initial = wrapper.find('output').text()
    const zoomIn = wrapper.findAll('button').find(b => b.attributes('aria-label') === 'Zoom in')!
    await zoomIn.trigger('click')
    expect(parseInt(wrapper.find('output').text())).toBeGreaterThan(parseInt(initial))
    await wrapper.findAll('button').find(b => b.text() === 'Reset layout')!.trigger('click')
    expect(wrapper.find('output').text()).toBe(initial)
  })
})
