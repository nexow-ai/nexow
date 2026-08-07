// The Links tab's animated header: a live radial map when there's something wired,
// three faint example nodes when there isn't (so the picture still explains the
// idea rather than rendering an empty square). Purely decorative — aria-hidden.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksRadialArt from '~/components/links/LinksRadialArt.vue'

describe('LinksRadialArt', () => {
  it('shows three faint placeholder nodes when nothing is wired yet', async () => {
    const wrapper = await mountSuspended(LinksRadialArt, { props: { nodes: [] } })

    expect(wrapper.findAll('.node--placeholder')).toHaveLength(3)
    expect(wrapper.findAll('.node')).toHaveLength(3)
  })

  it('renders one node and one connector line per wired item', async () => {
    const nodes = [
      { id: 'l1', kind: 'widget' as const, label: 'Chart' },
      { id: 'a1', kind: 'bot' as const, label: 'Price Alert' },
      { id: 'a2', kind: 'agent' as const, label: 'Research', accent: '#ff5500' }
    ]
    const wrapper = await mountSuspended(LinksRadialArt, { props: { nodes } })

    expect(wrapper.findAll('.node--placeholder')).toHaveLength(0)
    expect(wrapper.findAll('.node')).toHaveLength(3)
    expect(wrapper.find('svg').findAll('line.flow-line')).toHaveLength(3)
  })

  it('is decorative — the whole root is aria-hidden', async () => {
    const wrapper = await mountSuspended(LinksRadialArt, { props: { nodes: [] } })

    expect(wrapper.attributes('aria-hidden')).toBe('true')
  })
})
