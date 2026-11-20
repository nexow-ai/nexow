// Settings → General → Browse examples: the "Add screens" button and what it tells the
// user afterwards. The run itself is the seeder's (useStarterPack, pinned in
// test/account); what this modal owns is the part a user can get wrong or be lied to by:
//
//   - a click while a run is in flight adds nothing (the button is loading and
//     disabled, and the handler refuses even if a click gets through);
//   - a run that added only SOME of the picked screens says how many are missing,
//     instead of the "all examples were added" a complete run earns;
//   - a run that added nothing says so, and switches nowhere.
//
// The modal body is TELEPORTED to document.body by UModal, so assertions query the
// document, not the wrapper.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TemplateCategoriesModal from '~/components/account/TemplateCategoriesModal.vue'
import { idleSeedProgress, type ExampleSeedProgress } from '~/onboarding/exampleSeedProgress'

const { state } = vi.hoisted(() => ({
  state: {
    seed: null as unknown as ReturnType<typeof import('vitest')['vi']['fn']>,
    setActiveWorkspace: null as unknown as ReturnType<typeof import('vitest')['vi']['fn']>,
    toast: null as unknown as ReturnType<typeof import('vitest')['vi']['fn']>
  }
}))
state.seed = vi.fn()
state.setActiveWorkspace = vi.fn()
state.toast = vi.fn()

const seeding = ref(false)
const progress = ref<ExampleSeedProgress>(idleSeedProgress())

mockNuxtImport('useStarterPack', () => () => ({ seedExampleWorkspaces: state.seed, seeding }))
mockNuxtImport('useExampleSeedProgress', () => () => ({ progress }))
mockNuxtImport('useDashboards', () => () => ({ setActiveWorkspace: state.setActiveWorkspace }))
mockNuxtImport('useToast', () => () => ({ add: state.toast }))

// The grid is not what this file is about: a stand-in that picks two categories.
const Picker = {
  name: 'AccountTemplateCategoryPicker',
  emits: ['update:modelValue'],
  template: '<button data-pick @click="$emit(\'update:modelValue\', [\'journal\', \'predictions\'])" />'
}

let wrapper: VueWrapper | null = null
const addButton = () => document.querySelector('[data-action="add-examples"]') as HTMLButtonElement
const toastTitles = () => state.toast.mock.calls.map(([t]) => (t as { title: string, color: string }))

async function openWithPicks() {
  wrapper = (await mountSuspended(TemplateCategoriesModal, {
    props: { open: false },
    global: { stubs: { AccountTemplateCategoryPicker: Picker } }
  })) as VueWrapper
  await wrapper.setProps({ open: true })
  await flushPromises()
  ;(document.querySelector('[data-pick]') as HTMLButtonElement).click()
  await flushPromises()
}

/** What the seeder hands back, settled the way the test says. */
function run(result: string[] | Error, failedScreens = 0) {
  state.seed.mockImplementation(() => {
    seeding.value = true
    const done = (async () => {
      await Promise.resolve()
      seeding.value = false
      progress.value = { ...idleSeedProgress(), failedScreens }
      if (result instanceof Error) throw result
      return result
    })()
    done.catch(() => {})
    return { firstReady: done.then(() => {}, () => {}), done }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  seeding.value = false
  progress.value = idleSeedProgress()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('TemplateCategoriesModal', () => {
  it('says all examples were added and lands on the first new workspace', async () => {
    run(['ws-1', 'ws-2'])
    await openWithPicks()
    addButton().click()
    await flushPromises()

    expect(state.seed).toHaveBeenCalledWith({ categories: ['journal', 'predictions'] })
    expect(state.setActiveWorkspace).toHaveBeenCalledWith('ws-1')
    expect(toastTitles()).toEqual([expect.objectContaining({ title: 'All examples were added', color: 'primary' })])
  })

  it('says how many screens are missing when only part of the picks was added', async () => {
    run(['ws-1'], 2)
    await openWithPicks()
    addButton().click()
    await flushPromises()

    expect(state.setActiveWorkspace).toHaveBeenCalledWith('ws-1')
    expect(toastTitles()).toEqual([expect.objectContaining({ title: '2 screens could not be added', color: 'error' })])
  })

  it('says the examples could not be added when nothing was, and switches nowhere', async () => {
    run(new Error('No examples could be added'), 2)
    await openWithPicks()
    addButton().click()
    await flushPromises()

    expect(state.setActiveWorkspace).not.toHaveBeenCalled()
    expect(toastTitles()).toEqual([expect.objectContaining({ title: 'Could not add the examples', color: 'error' })])
  })

  it('is loading and disabled while a run is in flight, and a click adds nothing', async () => {
    run(['ws-1'])
    await openWithPicks()
    seeding.value = true
    await flushPromises()

    expect(addButton().disabled).toBe(true)
    expect(addButton().textContent).toContain('Adding…')
    addButton().click()
    await flushPromises()
    expect(state.seed).not.toHaveBeenCalled()
  })
})
