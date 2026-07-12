import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotBuilderStage from '~/components/bots/BotBuilderStage.vue'
import { emptyBuilder } from '~/bots/builder'

// The stage composes BotHub + BotNodeDrawer (each covered by its own test) around
// the action row. These assertions target the stage's OWN surface: the
// select-a-node hint and the save/reset controls it emits back to the panel.
const base = {
  builder: emptyBuilder(),
  selected: null,
  connections: [],
  saving: false,
  saveError: '',
  editing: false
}

describe('BotBuilderStage', () => {
  it('shows the sequence hint and node picker when nothing is selected', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: base })
    expect(wrapper.text()).toContain('Tap a node below to configure each step')
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(5)
  })

  it('hides the old select-node hint once a node is selected', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: { ...base, selected: 'processor' } })
    expect(wrapper.text()).not.toContain('Tap a node to configure it')
  })

  it('emits save and newBot from the action row', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: base })
    const save = wrapper.findAll('button').find((b) => b.text().includes('Create bot'))
    await save!.trigger('click')
    expect(wrapper.emitted('save')).toBeTruthy()
    const fresh = wrapper.findAll('button').find((b) => b.text().trim() === 'New')
    await fresh!.trigger('click')
    expect(wrapper.emitted('newBot')).toBeTruthy()
  })

  it('surfaces a save error when one is passed', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: { ...base, saveError: 'Something broke' } })
    expect(wrapper.text()).toContain('Something broke')
  })
})
