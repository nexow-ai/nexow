import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { useOnboarding } from '~/composables/account/useOnboarding'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'

type Onboarding = ReturnType<typeof useOnboarding>

async function withOnboarding(run: (o: Onboarding) => void | Promise<void>) {
  let api: Onboarding | null = null
  await mountSuspended(defineComponent({
    setup() {
      api = useOnboarding()
      return () => h('div')
    }
  }))
  await run(api as unknown as Onboarding)
}

// The account-switch race this guards against: at the moment a signup flow calls
// markNewAccount(), `seen` may still reflect whichever account was loaded BEFORE
// the new one rehydrates — stale leftover state, or a wholly different
// already-signed-in account (e.g. mid "Add account") — not the brand-new
// account's own (unset) flag. Gating on it here used to silently drop
// pendingNewAccount whenever that stale read happened to be true, so the tour
// never started even though the new account had genuinely never been onboarded.
// OnboardingTour.vue re-checks the freshly-rehydrated `seen` once bootState
// reaches 'ready' for the new account — that is the correct place to skip an
// already-onboarded one, not here.
describe('useOnboarding — markNewAccount', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
  })

  it('arms pendingNewAccount even when `seen` currently reads true', async () => {
    await withOnboarding((o) => {
      o.seen.value = true
      o.markNewAccount()
      expect(o.pendingNewAccount.value).toBe(true)
    })
  })

  it('arms pendingNewAccount when `seen` is already false', async () => {
    await withOnboarding((o) => {
      o.seen.value = false
      o.markNewAccount()
      expect(o.pendingNewAccount.value).toBe(true)
    })
  })
})
