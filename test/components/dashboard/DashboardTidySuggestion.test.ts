// The "your tiles are scattered" offer: shown for strewn tiles, never for a tidy
// screen, runs the toolbar's Arrange, and once dismissed stays away on that screen.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import DashboardTidySuggestion from '~/components/dashboard/DashboardTidySuggestion.vue'
import type { Dashboard } from '~/composables/widgets/useDashboards'

const { applyAutoLayout } = vi.hoisted(() => ({ applyAutoLayout: vi.fn() }))
mockNuxtImport('useDashboards', () => () => ({ applyAutoLayout }))

const tile = (id: string, fx: number, fy: number) => ({ id, title: id, fx, fy, fw: 0.06, fh: 0.1, tiled: true })
const screen = (widgets: unknown[], id = 's1') => ({ id, name: 'S', widgets }) as unknown as Dashboard

describe('DashboardTidySuggestion', () => {
  beforeEach(() => {
    applyAutoLayout.mockClear()
    localStorage.removeItem('nexow-tidy-suggestion-dismissed')
    useState('nexow-tidy-suggestion-dismissed').value = []
  })

  it('offers to arrange strewn tiles, through the toolbar Arrange', async () => {
    const wrapper = await mountSuspended(DashboardTidySuggestion, {
      props: { dashboard: screen([tile('a', 0.1, 0.1), tile('b', 0.5, 0.4), tile('c', 0.2, 0.7)]) }
    })
    expect(wrapper.find('[data-testid="tidy-suggestion"]').exists()).toBe(true)
    await wrapper.find('[data-testid="tidy-suggestion-arrange"]').trigger('click')
    expect(applyAutoLayout).toHaveBeenCalledWith('auto', 's1')
  })

  it('says nothing about a docked row', async () => {
    const wrapper = await mountSuspended(DashboardTidySuggestion, {
      props: { dashboard: screen([tile('a', 0, 0), tile('b', 0.07, 0), tile('c', 0.14, 0)]) }
    })
    expect(wrapper.find('[data-testid="tidy-suggestion"]').exists()).toBe(false)
  })

  it('stays away on a screen once dismissed', async () => {
    const strewn = [tile('a', 0.1, 0.1), tile('b', 0.5, 0.4), tile('c', 0.2, 0.7)]
    const wrapper = await mountSuspended(DashboardTidySuggestion, { props: { dashboard: screen(strewn, 's2') } })
    await wrapper.find('[data-testid="tidy-suggestion-dismiss"]').trigger('click')
    expect(wrapper.find('[data-testid="tidy-suggestion"]').exists()).toBe(false)
  })
})
