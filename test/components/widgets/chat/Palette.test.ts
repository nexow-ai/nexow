import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatPalette from '~/components/widgets/chat/Palette.vue'

describe('WidgetsChatPalette', () => {
  const items: any[] = [
    { id: 'cmd:compact', kind: 'command', label: '/compact', description: 'Fold' },
    { id: 'file:lib/a.js', kind: 'file', label: '@lib/a.js' }
  ]
  it('lists items, highlights one, emits pick on click and hover on mouseenter', async () => {
    const w = await mountSuspended(WidgetsChatPalette, { props: { items, highlighted: 1, kind: 'slash' } })
    const rows = w.findAll('.wc-palette-item')
    expect(rows).toHaveLength(2)
    expect(rows[1]!.classes()).toContain('wc-palette-item--active')
    expect(rows[1]!.attributes('aria-selected')).toBe('true')
    await rows[0]!.trigger('mouseenter')
    expect(w.emitted('hover')?.[0]).toEqual([0])
    await rows[0]!.trigger('click')
    expect(w.emitted('pick')?.[0]).toEqual([items[0]])
  })
  it('says when nothing matches', async () => {
    const w = await mountSuspended(WidgetsChatPalette, { props: { items: [], highlighted: 0, kind: 'mention' } })
    expect(w.text()).toContain('No matches')
  })
})
