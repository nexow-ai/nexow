import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { useOnboardingStage } from '~/composables/account/useOnboardingStage'

// COMPOSABLE test: assertions read the panel refs the stage drives, never the DOM.
//
// The load-bearing promise here is that the tour BORROWS the user's chrome and
// gives it back. A regression that leaves panels open (or closes ones the user
// had open) is invisible in a screenshot and infuriating in practice.

type Stage = ReturnType<typeof useOnboardingStage>

/** Every panel the stage can drive, as (key → its shared open flag). */
function panelFlags() {
  return {
    library: useState<boolean>('nexow-library-open', () => false),
    // NB: the storage key keeps the old "connectors" spelling on purpose
    // (see the connectors→connections rename: keys were deliberately preserved).
    connectors: useState<boolean>('nexow-connectors-open', () => false),
    copilot: useState<boolean>('nexow-copilot-open', () => false),
    community: useState<boolean>('nexow-community-open', () => false),
    themes: useState<boolean>('themes-panel-open', () => false),
    settings: useState<boolean>('nexow-settings-open', () => false),
    account: useState<boolean>('nexow-account-open', () => false)
  }
}

async function withStage(run: (stage: Stage) => void | Promise<void>) {
  let api: Stage | null = null
  await mountSuspended(defineComponent({
    setup() {
      api = useOnboardingStage()
      return () => h('div')
    }
  }))
  await run(api as unknown as Stage)
}

beforeEach(() => {
  for (const flag of Object.values(panelFlags())) flag.value = false
})

describe('useOnboardingStage', () => {
  it('opens exactly one panel at a time', async () => {
    await withStage((stage) => {
      stage.showOnly('library')
      const flags = panelFlags()
      expect(flags.library.value).toBe(true)

      stage.showOnly('community')
      expect(flags.community.value).toBe(true)
      expect(flags.library.value).toBe(false)
    })
  })

  // Marketplace is a tab of Widgets: the stop opens Widgets on it, and the user's own
  // tab comes back with the rest of the chrome.
  it('opens a panel on the tab a stop names, and puts the user’s tab back', async () => {
    const flags = panelFlags()
    const tab = useState<string>('nexow-library-tab', () => 'on-canvas')
    tab.value = 'screens'

    await withStage((stage) => {
      stage.snapshot()
      stage.showOnly('library', 'marketplace')
      expect(flags.library.value).toBe(true)
      expect(tab.value).toBe('marketplace')

      stage.restore()
      expect(flags.library.value).toBe(false)
      expect(tab.value).toBe('screens')
    })
  })

  it('restores the chrome exactly as the user left it', async () => {
    const flags = panelFlags()
    // The user was working with Community and Themes open.
    flags.community.value = true
    flags.themes.value = true

    await withStage((stage) => {
      stage.snapshot()
      stage.closeAll()
      stage.showOnly('library')
      stage.showOnly('account')

      expect(flags.community.value).toBe(false)
      expect(flags.account.value).toBe(true)

      stage.restore()

      expect(flags.community.value).toBe(true)
      expect(flags.themes.value).toBe(true)
      expect(flags.account.value).toBe(false)
      expect(flags.library.value).toBe(false)
    })
  })

  it('keeps the ORIGINAL snapshot when re-entered, never snapshotting its own mess', async () => {
    const flags = panelFlags()
    flags.settings.value = true

    await withStage((stage) => {
      stage.snapshot()
      stage.showOnly('community')
      // A second snapshot mid-tour must not record "community open" as the user's state.
      stage.snapshot()
      stage.restore()

      expect(flags.settings.value).toBe(true)
      expect(flags.community.value).toBe(false)
    })
  })

  it('is inert until a snapshot exists, so a stray restore cannot close things', async () => {
    const flags = panelFlags()
    flags.copilot.value = true

    await withStage((stage) => {
      stage.restore()
      expect(flags.copilot.value).toBe(true)
    })
  })

  it('forgets the snapshot after restoring (a second restore is a no-op)', async () => {
    const flags = panelFlags()
    flags.community.value = true

    await withStage((stage) => {
      stage.snapshot()
      stage.closeAll()
      stage.restore()
      expect(flags.community.value).toBe(true)

      // The user closes it themselves; a late restore must not resurrect it.
      flags.community.value = false
      stage.restore()
      expect(flags.community.value).toBe(false)
    })
  })
})
