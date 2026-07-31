// useTips — the product-tips preference and the confirm gate in front of it.
//
// What this protects:
//  - a new account gets tips (the default is ON, and nothing stored must read as OFF);
//  - the toast's "turn them off" action only ASKS. It opens the confirm modal and
//    leaves the preference alone, so cancelling the dialog cannot silently cost the
//    user their tips;
//  - the answer survives a reload, and lands in localStorage rather than
//    sessionStorage — it is an account preference that syncs, not per-window view
//    state (see utils/persistence/windowScope.ts);
//  - Settings → General can turn them back on without re-opening the dialog;
//  - the toast, the modal and the settings toggle all read one shared state.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { useTips, TIPS_ENABLED_KEY } from '~/composables/ui-chrome/useTips'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'

const CONFIRM_KEY = 'nexow-tips-deactivate-open'

type Tips = ReturnType<typeof useTips>

enableAutoUnmount(afterEach)

/**
 * Mount a bare harness so useTips binds inside a real component scope, the way the
 * tip toast / TipsDeactivateModal / Settings → General do.
 *
 * The Nuxt state is cleared inside `setup` (before useTips runs) so every case
 * starts from a genuinely cold boot: useState values otherwise outlive a mount and
 * one case's "off" would masquerade as the next case's default.
 *
 * `callers` mounts N independent consumers in one component, which is what the
 * shared-state case needs.
 */
async function mountTips(callers = 1): Promise<Tips[]> {
  const apis: Tips[] = []
  await mountSuspended(defineComponent({
    setup() {
      clearNuxtState([TIPS_ENABLED_KEY, CONFIRM_KEY])
      for (let i = 0; i < callers; i++) apis.push(useTips())
      return () => h('div')
    }
  }))
  await nextTick()
  return apis
}

async function mountOne(): Promise<Tips> {
  const [api] = await mountTips()
  return api!
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  // Drop the per-key init guards so each mount re-reads storage.
  __resetPersistedStateBindingsForTests()
})

describe('useTips', () => {
  it('gives a new account tips, with no dialog showing', async () => {
    const tips = await mountOne()

    expect(tips.tipsEnabled.value).toBe(true)
    expect(tips.deactivateConfirmOpen.value).toBe(false)
  })

  it('the toast\'s "turn off" action only ASKS — it never disables tips itself', async () => {
    const tips = await mountOne()

    tips.requestDeactivate()

    expect(tips.deactivateConfirmOpen.value).toBe(true)
    // The load-bearing half: cancelling the modal (its v-model writes false) must
    // leave the preference exactly where it was.
    expect(tips.tipsEnabled.value).toBe(true)

    tips.deactivateConfirmOpen.value = false
    expect(tips.tipsEnabled.value).toBe(true)
    expect(localStorage.getItem(TIPS_ENABLED_KEY)).not.toBe('false')
  })

  it('confirming turns tips off and dismisses the dialog', async () => {
    const tips = await mountOne()
    tips.requestDeactivate()

    tips.disableTips()

    expect(tips.tipsEnabled.value).toBe(false)
    expect(tips.deactivateConfirmOpen.value).toBe(false)
  })

  it('persists the choice to localStorage, the half of storage that syncs', async () => {
    const tips = await mountOne()

    tips.disableTips()
    await nextTick()

    expect(localStorage.getItem(TIPS_ENABLED_KEY)).toBe('false')
    // sessionStorage would make it per-window and keep it out of the sync bundle —
    // wrong for an account preference.
    expect(sessionStorage.getItem(TIPS_ENABLED_KEY)).toBeNull()

    tips.enableTips()
    await nextTick()
    expect(localStorage.getItem(TIPS_ENABLED_KEY)).toBe('true')
  })

  it('a reload restores tips-off rather than nagging again', async () => {
    localStorage.setItem(TIPS_ENABLED_KEY, 'false')

    const tips = await mountOne()

    expect(tips.tipsEnabled.value).toBe(false)
    expect(tips.deactivateConfirmOpen.value).toBe(false)
  })

  it('Settings can turn tips back on without re-opening the confirm dialog', async () => {
    localStorage.setItem(TIPS_ENABLED_KEY, 'false')
    const tips = await mountOne()
    expect(tips.tipsEnabled.value).toBe(false)

    tips.enableTips()

    expect(tips.tipsEnabled.value).toBe(true)
    expect(tips.deactivateConfirmOpen.value).toBe(false)
  })

  it('the toast, the modal and the settings toggle share one preference', async () => {
    const [toast, modal] = await mountTips(2)

    toast!.requestDeactivate()
    expect(modal!.deactivateConfirmOpen.value).toBe(true)

    // The modal confirms; the toast (and Settings) must see it.
    modal!.disableTips()
    expect(toast!.tipsEnabled.value).toBe(false)
    expect(toast!.deactivateConfirmOpen.value).toBe(false)
  })
})
