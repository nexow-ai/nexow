// The onboarding setup — the click-through that replaced the typed interview.
//
// Pinned here: every choice lands the moment it is tapped (the app repaints under the
// dialog, which is the point); the name is prefilled so most people never type; the
// category grid starts on sensible picks so Build is one click; Build seeds exactly
// the picks, FORCED (it is an explicit ask), lands the user on the new workspace and
// reports what actually landed; "start empty" seeds nothing; and bailing out before
// choosing is a `skip` (the host answers it with the default examples) while closing
// from the last step is a plain `done`.
//
// The category grid is the real TemplateCategoryPicker, reading the real catalogue.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import OnboardingSetup from '~/components/account/OnboardingSetup.vue'
import { emptyAnswers, type OnboardingAnswers } from '~/onboarding/script'
import { useAuth } from '~/composables/account/useAuth'
import { categoryById, seededSlugs, DEFAULT_CATEGORY_IDS, TEMPLATE_CATEGORIES } from '~/onboarding/templateCategories'

const answers = ref<OnboardingAnswers>(emptyAnswers())
const setAnswer = vi.fn(<K extends keyof OnboardingAnswers>(key: K, value: OnboardingAnswers[K]) => {
  answers.value = { ...answers.value, [key]: value }
})
const apply = {
  applyName: vi.fn(async () => {}),
  applyColor: vi.fn(async () => {}),
  applyLocale: vi.fn(async () => {})
}

interface FakeWorkspace { id: string, dashboards: { widgets: unknown[] }[] }
const workspaces = ref<FakeWorkspace[]>([])
const setActiveWorkspace = vi.fn()
const seedStarterPack = vi.fn(async (opts?: { categories?: readonly string[], onProgress?: (d: number, t: number) => void }) => {
  const picks = opts?.categories ?? []
  picks.forEach((_, i) => opts?.onProgress?.(i + 1, picks.length))
  // Pretend one example of the first category failed to load: the ready step must
  // report what landed, not what was asked for.
  const dashboards = picks.map((id, i) => ({
    widgets: Array.from({ length: seededSlugs(categoryById(id)!).length - (i === 0 ? 1 : 0) }, () => ({}))
  }))
  workspaces.value = [...workspaces.value, { id: 'examples', dashboards }]
  return 'examples'
})

mockNuxtImport('useOnboarding', () => () => ({ answers, setAnswer }))
mockNuxtImport('useOnboardingApply', () => () => apply)
mockNuxtImport('useStarterPack', () => () => ({ seedStarterPack }))
mockNuxtImport('useDashboards', () => () => ({ workspaces, setActiveWorkspace }))

const live: VueWrapper[] = []

async function mount(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(OnboardingSetup, {
    global: { stubs: { AccountOnboardingRobot: true } }
  })
  live.push(wrapper as unknown as VueWrapper)
  return wrapper as unknown as VueWrapper
}

async function toInterests(wrapper: VueWrapper) {
  await wrapper.find('[data-action="continue"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.find('.tcp-card').exists()).toBe(true))
}

const pickedCards = (wrapper: VueWrapper) =>
  wrapper.findAll('.tcp-card.is-on').map((c) => c.attributes('data-category'))

beforeEach(() => {
  answers.value = emptyAnswers()
  // The real auth store: plugins read it during app init, so it isn't mocked.
  useAuth().profile.value = null
  workspaces.value = [{ id: 'home', dashboards: [] }]
  vi.clearAllMocks()
})

afterEach(() => {
  while (live.length) live.pop()!.unmount()
  document.body.innerHTML = ''
})

describe('OnboardingSetup — you', () => {
  it('prefills the name from the account, so most people never type', async () => {
    useAuth().profile.value = { display_name: 'Ada Lovelace', username: 'ada' } as ReturnType<typeof useAuth>['profile']['value']
    const wrapper = await mount()
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('Ada Lovelace')
  })

  it('repaints the moment a colour is tapped', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-color="violet"]').trigger('click')
    expect(setAnswer).toHaveBeenCalledWith('color', '#8b5cf6')
    expect(apply.applyColor).toHaveBeenCalledWith('#8b5cf6')
    expect(wrapper.find('[data-color="violet"]').attributes('aria-checked')).toBe('true')
  })

  it('switches language the moment a chip is tapped', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-locale="es"]').trigger('click')
    expect(setAnswer).toHaveBeenCalledWith('locale', 'es')
    expect(apply.applyLocale).toHaveBeenCalledWith('es')
  })

  it('records and applies a typed name on Continue', async () => {
    const wrapper = await mount()
    await wrapper.find('input').setValue('  Grace  ')
    await toInterests(wrapper)
    expect(setAnswer).toHaveBeenCalledWith('name', 'Grace')
    expect(apply.applyName).toHaveBeenCalledWith('Grace')
  })
})

describe('OnboardingSetup — interests', () => {
  it('shows every category, with the defaults already ticked', async () => {
    const wrapper = await mount()
    await toInterests(wrapper)
    expect(wrapper.findAll('.tcp-card')).toHaveLength(TEMPLATE_CATEGORIES.length)
    expect(pickedCards(wrapper)).toEqual([...DEFAULT_CATEGORY_IDS])
  })

  it('starts from last time\'s picks on a replay', async () => {
    answers.value = { ...emptyAnswers(), categories: ['health', 'games'] }
    const wrapper = await mount()
    await toInterests(wrapper)
    expect(pickedCards(wrapper)).toEqual(['health', 'games'])
  })

  it('toggles cards and keeps a running total', async () => {
    const wrapper = await mount()
    await toInterests(wrapper)
    await wrapper.find('[data-category="trading"]').trigger('click')
    await wrapper.find('[data-category="health"]').trigger('click')
    // Catalogue order, whatever the click order: productivity sits before health.
    expect(pickedCards(wrapper)).toEqual(['realtime', 'productivity', 'health', 'games'])
    const widgets = ['realtime', 'health', 'productivity', 'games']
      .reduce((n, id) => n + seededSlugs(categoryById(id)!).length, 0)
    expect(wrapper.find('.obs-summary').text()).toBe(`4 screens · ${widgets} widgets`)
  })

  it('holds Build until something is picked', async () => {
    const wrapper = await mount()
    await toInterests(wrapper)
    for (const id of DEFAULT_CATEGORY_IDS) await wrapper.find(`[data-category="${id}"]`).trigger('click')
    expect(wrapper.find('[data-action="build"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.obs-summary').text()).toBe('Pick at least one category')
  })
})

describe('OnboardingSetup — build', () => {
  it('seeds exactly the picks, forced, lands on them and reports what landed', async () => {
    const wrapper = await mount()
    await toInterests(wrapper)
    await wrapper.find('[data-category="trading"]').trigger('click')
    await wrapper.find('[data-action="build"]').trigger('click')

    await vi.waitFor(() => expect(wrapper.find('[data-action="tour"]').exists()).toBe(true))
    const picks = ['realtime', 'productivity', 'games']
    expect(seedStarterPack).toHaveBeenCalledWith(expect.objectContaining({ force: true, categories: picks }))
    expect(answers.value.categories).toEqual(picks)
    expect(setActiveWorkspace).toHaveBeenCalledWith('examples')

    // One example of the first category "failed": the count is what landed.
    const landed = picks.reduce((n, id) => n + seededSlugs(categoryById(id)!).length, 0) - 1
    expect(wrapper.text()).toContain(`3 screens and ${landed} working widgets`)
  })

  it('says so, and leaves the canvas alone, when the examples could not be fetched', async () => {
    seedStarterPack.mockResolvedValueOnce(null as unknown as string)
    const wrapper = await mount()
    await toInterests(wrapper)
    await wrapper.find('[data-action="build"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-action="tour"]').exists()).toBe(true))
    expect(setActiveWorkspace).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain("couldn't fetch the examples")
  })

  it('"start empty" seeds nothing and goes straight to the end', async () => {
    const wrapper = await mount()
    await toInterests(wrapper)
    await wrapper.find('[data-action="skip-examples"]').trigger('click')
    expect(seedStarterPack).not.toHaveBeenCalled()
    expect(answers.value.categories).toEqual([])
    expect(wrapper.find('[data-action="tour"]').exists()).toBe(true)
  })
})

describe('OnboardingSetup — ways out', () => {
  it('skipping before choosing is a skip, so the host can still seed the defaults', async () => {
    const wrapper = await mount()
    await wrapper.find('.obs-skip').trigger('click')
    expect(wrapper.emitted('skip')).toHaveLength(1)
    expect(wrapper.emitted('done')).toBeUndefined()
  })

  it('Esc before choosing is a skip too; on the last step it is a plain close', async () => {
    const wrapper = await mount()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('skip')).toHaveLength(1)

    await toInterests(wrapper)
    await wrapper.find('[data-action="skip-examples"]').trigger('click')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('done')).toHaveLength(1)
  })

  it('the last step offers the tour or a plain close', async () => {
    const wrapper = await mount()
    await toInterests(wrapper)
    await wrapper.find('[data-action="skip-examples"]').trigger('click')
    await wrapper.find('[data-action="tour"]').trigger('click')
    await wrapper.find('[data-action="explore"]').trigger('click')
    expect(wrapper.emitted('tour')).toHaveLength(1)
    expect(wrapper.emitted('done')).toHaveLength(1)
  })
})
