import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { useReleaseBanner } from '~/composables/ui-chrome/useReleaseBanner'
import { useOnboarding } from '~/composables/account/useOnboarding'

// The component test mocks this composable wholesale, so the visibility rules
// themselves live here — in particular that the banner yields to onboarding.
//
// The highlights are seeded by mutating the real runtimeConfig rather than by
// mocking useRuntimeConfig: Nuxt's own plugins read that config during setup, and
// replacing it wholesale breaks the router before the test ever runs.
type Banner = ReturnType<typeof useReleaseBanner>

async function withBanner(run: (b: Banner) => void) {
  let api: Banner | null = null
  await mountSuspended(defineComponent({
    setup() {
      const cfg = useRuntimeConfig()
      ;(cfg.public as Record<string, unknown>).appVersion = '9.9.9'
      ;(cfg.public as Record<string, unknown>).releaseHighlights = ['widgets — a shiny new thing']
      api = useReleaseBanner()
      return () => h('div')
    }
  }))
  run(api as unknown as Banner)
}

beforeEach(() => {
  useState<string | null>('nexow-release-banner-dismissed', () => null).value = null
  useOnboarding().phase.value = 'idle'
})

describe('useReleaseBanner', () => {
  it('shows an undismissed version', async () => {
    await withBanner(b => expect(b.visible.value).toBe(true))
  })

  it('hides once dismissed for this version', async () => {
    await withBanner((b) => {
      b.dismiss()
      expect(b.visible.value).toBe(false)
    })
  })

  it('yields while onboarding is running, then returns afterwards', async () => {
    const onboarding = useOnboarding()

    await withBanner((b) => {
      // A brand-new account meets both at once; "what's new in v9.9.9" means
      // nothing to someone who arrived ten seconds ago.
      onboarding.phase.value = 'terminal'
      expect(b.visible.value).toBe(false)

      onboarding.phase.value = 'tour'
      expect(b.visible.value).toBe(false)

      // Deferred, not lost: it's once-per-version, so it shows after the robot leaves.
      onboarding.phase.value = 'idle'
      expect(b.visible.value).toBe(true)
    })
  })
})
