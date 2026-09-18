// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { buildCopilotHistory } from '~/copilot/copilotHistory'
import type { CopilotMessage } from '~/copilot/copilotTypes'

const user = (id: string, text: string): CopilotMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }]
})

describe('buildCopilotHistory', () => {
  it('keeps a thinking-only assistant turn so the next user message does not sit next to the previous one', () => {
    const history = buildCopilotHistory([
      user('u1', 'update my oanda widgets'),
      {
        id: 'a1',
        role: 'assistant',
        status: 'done',
        events: [{ id: 't1', type: 'thinking', text: 'I should list the widgets first.', done: true }]
      },
      user('u2', 'did you update the widgets?')
    ])
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(history[1]?.content).toBe('I should list the widgets first.')
    expect(history[2]?.content).toEqual([{ type: 'text', text: 'did you update the widgets?' }])
  })

  it('keeps an errored assistant turn so a retry is still a legal request', () => {
    const history = buildCopilotHistory([
      user('u1', 'hello'),
      {
        id: 'a1',
        role: 'assistant',
        status: 'error',
        events: [{ id: 'e1', type: 'error', message: 'The AI service is temporarily unavailable' }]
      },
      user('u2', 'try again')
    ])
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(history[1]?.content).toBe('The AI service is temporarily unavailable')
  })

  it('merges consecutive user turns if an assistant bubble produced nothing at all', () => {
    const history = buildCopilotHistory([
      user('u1', 'first'),
      { id: 'a1', role: 'assistant', status: 'done', events: [] },
      user('u2', 'second')
    ])
    expect(history).toHaveLength(1)
    expect(history[0]?.role).toBe('user')
    expect(history[0]?.content).toEqual([
      { type: 'text', text: 'first' },
      { type: 'text', text: 'second' }
    ])
  })
})
