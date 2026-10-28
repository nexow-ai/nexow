import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { useOnboardingStarter } from '~/composables/account/useOnboardingStarter'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetDraft } from '~/composables/widgets/useWidgetDraft'
import { useWidgetView } from '~/composables/widgets/useWidgetView'

type Starter = ReturnType<typeof useOnboardingStarter>

async function withStarter(run: (s: Starter, d: ReturnType<typeof useDashboards>) => void | Promise<void>) {
  let api: Starter | null = null
  let dash: ReturnType<typeof useDashboards> | null = null
  await mountSuspended(defineComponent({
    setup() {
      api = useOnboardingStarter()
      dash = useDashboards()
      return () => h('div')
    }
  }))
  await run(api as unknown as Starter, dash as unknown as ReturnType<typeof useDashboards>)
}

beforeEach(() => {
  useState('nexow-dashboards', () => []).value = []
})

describe('useOnboardingStarter', () => {
  it('builds a prompt from what the user told the robot', async () => {
    await withStarter((starter) => {
      const feeds = starter.starterPrompt({ library: 'feeds', connections: 'stocks' })
      expect(feeds).toContain('headline feed')
      expect(feeds).toContain('S&P 500')

      const charts = starter.starterPrompt({ library: 'charts', connections: 'crypto' })
      expect(charts).toContain('chart')
      expect(charts).toContain('Bitcoin')
      // The {subject} placeholder must actually be filled, never shipped raw.
      expect(charts).not.toContain('{subject}')
    })
  })

  it('builds it from the first example category picked at setup', async () => {
    await withStarter((starter) => {
      // Catalogue order decides "first", not click order: trading comes before games.
      const prompt = starter.starterPrompt({ library: 'feeds' }, ['games', 'trading'])
      expect(prompt).toContain('order-flow')
      // The legacy picks are only the fallback — the category wins.
      expect(prompt).not.toContain('headline feed')
    })
  })

  it('falls back to the legacy picks when no known category was picked', async () => {
    await withStarter((starter) => {
      expect(starter.starterPrompt({ library: 'feeds' }, ['retired-category'])).toContain('headline feed')
      expect(starter.starterPrompt({ library: 'feeds' }, [])).toContain('headline feed')
    })
  })

  it('still produces a sensible prompt when every question was skipped', async () => {
    await withStarter((starter) => {
      const prompt = starter.starterPrompt(undefined)
      expect(prompt).toContain('Bitcoin')
      expect(prompt).not.toContain('{subject}')
    })
  })

  it('adds a box to the canvas with its composer already prefilled', async () => {
    await withStarter((starter, dashboards) => {
      const board = dashboards.activeDashboard.value
      expect(board, 'a default screen should exist').toBeTruthy()
      const before = board!.widgets.length

      const id = starter.createStarterWidget({ library: 'feeds', connections: 'crypto' })

      expect(id).toBeTruthy()
      expect(board!.widgets.length).toBe(before + 1)

      // The draft is what makes this a one-click first widget.
      const draft = useWidgetDraft(() => id!).draft.value
      expect(draft).toContain('headline feed')
      expect(draft).toContain('Bitcoin')

      // …and it must be VISIBLE: the box opens on its composer, not on the
      // blank-widget hero, which would hide the prompt the send-off promised.
      expect(useWidgetView().get(id!)).toBe('prompt')
    })
  })

  it('refuses to touch a locked screen and says so by returning null', async () => {
    await withStarter((starter, dashboards) => {
      const board = dashboards.activeDashboard.value!
      board.locked = true
      const before = board.widgets.length

      expect(starter.createStarterWidget({})).toBeNull()
      expect(board.widgets.length).toBe(before)
    })
  })
})
