import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotCreationSequence from '~/components/bots/BotCreationSequence.vue'
import { emptyBuilder } from '~/bots/builder'

describe('BotCreationSequence', () => {
  it('renders participant headers and numbered steps', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: { builder: emptyBuilder(), phase: 'idle' }
    })
    expect(wrapper.text()).toContain('User')
    expect(wrapper.text()).toContain('Source')
    expect(wrapper.find('circle').exists()).toBe(true)
    expect(wrapper.findAll('text').length).toBeGreaterThan(4)
  })

  it('shows AI participant during generation', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: {
        builder: emptyBuilder(),
        phase: 'generating',
        generating: true,
        aiPhase: 'thinking'
      }
    })
    expect(wrapper.text()).toContain('AI')
    expect(wrapper.text()).toContain('Analyzing prompt')
  })

  it('shows cloud persist step while saving', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: {
        builder: emptyBuilder(),
        phase: 'saving',
        visitedNodes: ['source', 'trigger', 'processor', 'out-notify'],
        saving: true
      }
    })
    expect(wrapper.text()).toContain('Cloud')
    expect(wrapper.text()).toContain('Create bot')
  })
})
