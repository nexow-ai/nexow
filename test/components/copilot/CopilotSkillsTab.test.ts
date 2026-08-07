// The Skills tab: search + category filtering over the library, loading a skill
// into the composer, and the inline "+ New" form for a custom (device-local) skill.
// Built-ins can never be deleted from here — only entries the user saved themselves.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotSkillsTab from '~/components/copilot/CopilotSkillsTab.vue'
import type { CopilotSkill } from '~/copilot/copilotSkills'

interface State {
  skills: Ref<CopilotSkill[]>
  addSkill: ReturnType<typeof vi.fn>
  deleteSkill: ReturnType<typeof vi.fn>
  useSkill: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    addSkill: vi.fn(),
    deleteSkill: vi.fn(),
    useSkill: vi.fn()
  } as unknown as State
}))
state.skills = ref<CopilotSkill[]>([])

mockNuxtImport('useCopilotSkills', () => () => ({
  skills: state.skills,
  customSkills: ref([]),
  addSkill: state.addSkill,
  deleteSkill: state.deleteSkill,
  useSkill: state.useSkill
}))

const skill = (over: Partial<CopilotSkill> = {}): CopilotSkill => ({
  id: 's1',
  category: 'widgets',
  icon: 'i-lucide-candlestick-chart',
  title: 'Price chart',
  description: 'Chart BTC vs ETH',
  prompt: 'Build a widget charting BTC vs ETH',
  builtin: true,
  ...over
})

beforeEach(() => {
  state.skills.value = []
  vi.clearAllMocks()
})

const mount = () => mountSuspended(CopilotSkillsTab)

describe('CopilotSkillsTab', () => {
  it('lists every skill by title', async () => {
    state.skills.value = [skill(), skill({ id: 's2', title: 'Watchlist' })]
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Price chart')
    expect(wrapper.text()).toContain('Watchlist')
  })

  it('loads a skill into the composer on click', async () => {
    const s = skill()
    state.skills.value = [s]
    const wrapper = await mount()
    await wrapper.find('button.skill-card').trigger('click')

    expect(state.useSkill).toHaveBeenCalledWith(s)
  })

  it('filters by search text across title, description, and prompt', async () => {
    state.skills.value = [skill(), skill({ id: 's2', title: 'Watchlist', description: 'Live prices', prompt: 'watchlist' })]
    const wrapper = await mount()
    await wrapper.find('input').setValue('watchlist')
    await nextTick()

    expect(wrapper.text()).toContain('Watchlist')
    expect(wrapper.text()).not.toContain('Price chart')
  })

  it('filters by category chip', async () => {
    state.skills.value = [skill({ category: 'widgets' }), skill({ id: 's2', title: 'Research', category: 'web' })]
    const wrapper = await mount()
    const webChip = wrapper.findAll('button').find((b) => b.text() === 'Web')!
    await webChip.trigger('click')
    await nextTick()

    expect(wrapper.text()).toContain('Research')
    expect(wrapper.text()).not.toContain('Price chart')
  })

  it('shows an empty state with no matches, and a way back to the full list', async () => {
    state.skills.value = [skill()]
    const wrapper = await mount()
    await wrapper.find('input').setValue('nonexistent-zzz')
    await nextTick()

    expect(wrapper.text()).toContain('No skills match')

    const clear = wrapper.findAll('button').find((b) => b.text().includes('Clear filters'))!
    await clear.trigger('click')
    await nextTick()

    expect(wrapper.text()).toContain('Price chart')
  })

  it('only offers delete on custom (non-builtin) skills', async () => {
    state.skills.value = [skill({ builtin: true }), skill({ id: 's2', title: 'Mine', builtin: false })]
    const wrapper = await mount()

    expect(wrapper.findAll('button[aria-label="Delete skill"]')).toHaveLength(1)
  })

  it('deletes only the skill that was clicked', async () => {
    state.skills.value = [skill({ id: 's2', title: 'Mine', builtin: false })]
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Delete skill"]').trigger('click')

    expect(state.deleteSkill).toHaveBeenCalledWith('s2')
    expect(state.useSkill).not.toHaveBeenCalled()
  })

  describe('adding a custom skill', () => {
    it('disables Save until both a title and a prompt are filled in', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="New skill"]').trigger('click')

      const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('Save skill'))!
      expect(saveBtn.attributes('disabled')).toBeDefined()
    })

    it('saves the new skill and closes the form', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="New skill"]').trigger('click')

      const inputs = wrapper.findAll('input')
      // inputs[0] is the search box; the form's title field is the next one.
      await inputs[1]!.setValue('My new skill')
      await wrapper.find('textarea').setValue('Do the custom thing')
      await nextTick()

      const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('Save skill'))!
      expect(saveBtn.attributes('disabled')).toBeUndefined()
      await saveBtn.trigger('click')

      expect(state.addSkill).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'My new skill', prompt: 'Do the custom thing' })
      )
    })
  })
})
