// When a step comes back with a question, the answers must be OUTSIDE the tool
// card — the one moment the Copilot is waiting on the user cannot be hidden
// behind a disclosure triangle — and picking one must send it as the next turn.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotEventItem from '~/components/copilot/CopilotEventItem.vue'
import type { CopilotEvent } from '~/copilot/copilotTypes'

const streaming = ref(false)
const api = vi.hoisted(() => ({ send: vi.fn(), regenerate: vi.fn() }))

vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => ({
    send: api.send,
    regenerate: api.regenerate,
    isStreaming: computed(() => streaming.value)
  })
}))

const stubs = { UIcon: true, UButton: true, CodeBlock: true, CodeStreamView: true }

type ToolEvent = Extract<CopilotEvent, { type: 'tool' }>

function toolEvent(over: Partial<ToolEvent> = {}): ToolEvent {
  return {
    id: 'e1',
    type: 'tool',
    useId: 'u1',
    name: 'create_widget',
    kind: 'build',
    title: 'create_widget',
    input: { prompt: 'a kanban board' },
    status: 'done',
    startedAt: 0,
    ...over
  } as ToolEvent
}

describe('CopilotEventItem answer options', () => {
  beforeEach(() => {
    api.send.mockClear()
    streaming.value = false
  })

  it('renders the answers under the card and sends the picked one', async () => {
    const wrapper = await mountSuspended(CopilotEventItem, {
      props: {
        event: toolEvent({
          ask: { question: 'Which columns?', options: ['To do / Doing / Done', 'Backlog / Shipped'] }
        })
      },
      global: { stubs }
    })
    const options = wrapper.findAll('button.choice-option')
    expect(options).toHaveLength(2)
    await options[1]!.trigger('click')
    expect(api.send).toHaveBeenCalledWith('Backlog / Shipped')
  })

  it('does not offer answers on an ordinary step', async () => {
    const wrapper = await mountSuspended(CopilotEventItem, {
      props: { event: toolEvent({ name: 'query_database', kind: 'db' }) },
      global: { stubs }
    })
    expect(wrapper.findAll('button.choice-option')).toHaveLength(0)
  })

  it('refuses to answer while a turn is already in flight', async () => {
    streaming.value = true
    const wrapper = await mountSuspended(CopilotEventItem, {
      props: { event: toolEvent({ ask: { question: 'Which columns?', options: ['To do'] } }) },
      global: { stubs }
    })
    const option = wrapper.get('button.choice-option')
    expect(option.attributes('disabled')).toBeDefined()
    await option.trigger('click')
    expect(api.send).not.toHaveBeenCalled()
  })

  it('keeps the picked answer checked and locked', async () => {
    const wrapper = await mountSuspended(CopilotEventItem, {
      props: {
        event: toolEvent({
          ask: {
            question: 'Which columns?',
            options: ['To do / Doing / Done', 'Backlog / Shipped'],
            selected: 'Backlog / Shipped'
          }
        })
      },
      global: { stubs }
    })
    expect(wrapper.find('.choice-options--answered').exists()).toBe(true)
    const options = wrapper.findAll('button.choice-option')
    expect(options[1]!.classes()).toContain('choice-option--selected')
    await options[0]!.trigger('click')
    expect(api.send).not.toHaveBeenCalled()
  })
})
