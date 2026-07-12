import { describe, it, expect } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotBuilderStage from '~/components/bots/BotBuilderStage.vue'
import { emptyBuilder } from '~/bots/builder'

// Stub children the stage composes — each has its own test file. UButton is stubbed
// because @nuxt/ui's Link/Slot chain is flaky under mountSuspended without UApp.
const buttonStub = defineComponent({
  name: 'UButton',
  props: { label: { type: String, default: '' } },
  emits: ['click'],
  setup(props, { emit }) {
    return () => h('button', { type: 'button', onClick: () => emit('click') }, props.label)
  }
})

const stubs = {
  BotCreationSequence: { template: '<div data-testid="creation-sequence" />' },
  BotNodeDrawer: { template: '<div data-testid="node-drawer" />' },
  UButton: buttonStub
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
    expect(wrapper.find('[data-testid="creation-sequence"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Tap a node below to configure each step')
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(5)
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
})
