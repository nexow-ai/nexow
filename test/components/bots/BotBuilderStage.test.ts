import { describe, it, expect } from 'vitest'
import { mockComponent } from '@nuxt/test-utils/runtime'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotBuilderStage from '~/components/bots/BotBuilderStage.vue'
import { emptyBuilder } from '~/bots/builder'

mockComponent('UButton', {
  props: ['label', 'loading'],
  emits: ['click'],
  template: '<button type="button" :disabled="loading" @click="$emit(\'click\')">{{ label }}</button>'
})

const stubs = {
  BotNodeDrawer: { template: '<div data-testid="node-drawer" />' }
}

const base = {
  builder: emptyBuilder(),
  selected: null,
  connections: [],
  saving: false,
  saveError: '',
  editing: false
}

describe('BotBuilderStage', () => {
  it('renders the sequence diagram and node picker', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: base, global: { stubs } })
    expect(wrapper.text()).toContain('User')
    expect(wrapper.text()).toContain('Source')
    expect(wrapper.text()).toContain('Tap a node below to configure each step')
    // All six hub nodes are pickable — the database output shipped, so nothing on
    // the stage is gated behind `comingSoon` any more.
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(6)
  })

  it('emits select when a node chip is clicked', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: base, global: { stubs } })
    await wrapper.get('button[aria-label="Source"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['source'])
  })

  it('emits save and newBot from the action row', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: base, global: { stubs } })
    const save = wrapper.findAll('button').find((b) => b.text().includes('Create bot'))
    await save!.trigger('click')
    expect(wrapper.emitted('save')).toBeTruthy()
    const fresh = wrapper.findAll('button').find((b) => b.text().trim() === 'New')
    await fresh!.trigger('click')
    expect(wrapper.emitted('newBot')).toBeTruthy()
  })

  it('surfaces a save error when one is passed', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, { props: { ...base, saveError: 'Something broke' }, global: { stubs } })
    expect(wrapper.text()).toContain('Something broke')
  })

  it('highlights visited nodes in the picker', async () => {
    const wrapper = await mountSuspended(BotBuilderStage, {
      props: { ...base, visitedNodes: ['source', 'trigger'] },
      global: { stubs }
    })
    const source = wrapper.get('button[aria-label="Source"]')
    expect(source.classes()).toContain('ring-success/30')
  })
})
