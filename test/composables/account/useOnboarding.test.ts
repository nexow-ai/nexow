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

// Replaying from Settings promises "the tour" — so an account the robot already
// interviewed must NOT be re-asked for a name it knows. Answers are kept and the
// walkthrough starts directly; only an account with no recorded interview
// (cleared storage, imported profile) meets the terminal first.
describe('useOnboarding — restart (replay)', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
  })

  it('keeps the answers and goes straight to the tour when a name is on record', async () => {
    await withOnboarding((o) => {
      o.setAnswer('name', 'Vincent')
      o.setAnswer('color', '#10b981')
      o.restart()
      expect(o.phase.value).toBe('tour')
      expect(o.stepIndex.value).toBe(0)
      expect(o.answers.value.name).toBe('Vincent')
      expect(o.answers.value.color).toBe('#10b981')
    })
  })

  it('runs the interview first when there is no recorded name', async () => {
    await withOnboarding((o) => {
      // useState is shared across mounts within this file — start from a blank name.
      o.setAnswer('name', '')
      o.restart()
      expect(o.phase.value).toBe('terminal')
    })
  })
})
