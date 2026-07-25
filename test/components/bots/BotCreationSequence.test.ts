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

  it('shows phase badge and progress counter', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: { builder: emptyBuilder(), phase: 'idle' }
    })
    expect(wrapper.text()).toContain('Start building')
    expect(wrapper.text()).toMatch(/\d+ \/ \d+ steps/)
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
    expect(wrapper.text()).toContain('Generating with AI')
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
    expect(wrapper.text()).toContain('Deploying')
  })

  it('emits select when a clickable participant header is clicked', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: { builder: emptyBuilder(), phase: 'idle' }
    })
    const sourceHeader = wrapper.findAll('text').find((t) => t.text() === 'Source')
    await sourceHeader!.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['source'])
  })

  it('renders dashed response arrows for response steps', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: {
        builder: { ...emptyBuilder(), title: 'BTC alert' },
        phase: 'configuring',
        visitedNodes: ['source', 'trigger', 'processor', 'out-notify']
      }
    })
    expect(wrapper.text()).toContain('Ready to deploy')
    const dashed = wrapper.findAll('line').filter((l) => l.attributes('stroke-dasharray'))
    expect(dashed.length).toBeGreaterThan(0)
  })

  it('sizes the SVG viewBox to step geometry (not a fixed square)', async () => {
    const wrapper = await mountSuspended(BotCreationSequence, {
      props: {
        builder: emptyBuilder(),
        phase: 'configuring',
        visitedNodes: ['source', 'trigger', 'processor', 'out-notify'],
        expanded: true
      }
    })
    const vb = wrapper.find('svg').attributes('viewBox')
    // Fixed 0 0 100 100 + a tiny px height collapsed the diagram in the wide modal.
    expect(vb).not.toBe('0 0 100 100')
    expect(vb).toMatch(/^0 0 100 \d+(\.\d+)?$/)
    expect(wrapper.find('svg').attributes('style')).toMatch(/aspect-ratio/i)
  })
})
