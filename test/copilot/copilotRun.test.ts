// The durable-run contract (app/copilot/copilotRun.ts): what the run route admits,
// and how the browser reads the frames back.

import { describe, it, expect } from 'vitest'
import { parseCopilotRunFrame, readRunProgress, validateCopilotRunBody } from '~/copilot/copilotRun'

const good = () => ({
  conversationId: 'c1',
  turnId: 't1',
  model: 'anthropic/claude-sonnet-5.5',
  reasoningLevel: 'deep',
  webSearch: true,
  scope: { connectors: true, widgets: false, trading: true },
  history: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  userText: 'hi',
  userMessage: { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
  activeScreenId: 's1',
  workspaceId: 'w1'
})

describe('validateCopilotRunBody', () => {
  it('admits a well-formed turn with its dial and scope', () => {
    const r = validateCopilotRunBody(good())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.conversationId).toBe('c1')
    expect(r.turnId).toBe('t1')
    expect(r.payload).toMatchObject({
      model: 'anthropic/claude-sonnet-5.5',
      reasoningLevel: 'deep',
      webSearch: true,
      scope: { connectors: true, widgets: false, trading: true },
      userText: 'hi',
      activeScreenId: 's1',
      workspaceId: 'w1'
    })
  })

  it('rejects an unknown model rather than falling back to an expensive one', () => {
    const r = validateCopilotRunBody({ ...good(), model: 'claude-mega-9' })
    expect(r).toMatchObject({ ok: false, message: 'Unknown model' })
  })

  it('requires the history to end on the user turn', () => {
    const r = validateCopilotRunBody({ ...good(), history: [{ role: 'assistant', content: 'x' }] })
    expect(r.ok).toBe(false)
  })

  it('defaults the dial and the scope flags sensibly', () => {
    const r = validateCopilotRunBody({ ...good(), reasoningLevel: 'turbo', scope: {}, webSearch: undefined })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.payload.reasoningLevel).toBe('balanced')
    expect(r.payload.scope).toEqual({ connectors: true, widgets: true, trading: false })
    expect(r.payload.webSearch).toBe(true)
  })

  it('admits the server messages tool only for a client without the app group', () => {
    const plain = validateCopilotRunBody({ ...good(), scope: { messages: true } })
    expect(plain.ok && plain.payload.scope.messages).toBe(true)
    const app = validateCopilotRunBody({ ...good(), scope: { messages: true, app: true }, browserTools: true, originTab: 'tab-1' })
    expect(app.ok && app.payload.scope).toMatchObject({ app: true })
    expect(app.ok && 'messages' in app.payload.scope).toBe(false)
    const truthy = validateCopilotRunBody({ ...good(), scope: { messages: 'yes' } })
    expect(truthy.ok && 'messages' in truthy.payload.scope).toBe(false)
  })

  it('refuses a body without the user message the settle needs', () => {
    const r = validateCopilotRunBody({ ...good(), userMessage: undefined })
    expect(r).toMatchObject({ ok: false, message: 'Missing userMessage' })
  })
})

describe('parseCopilotRunFrame', () => {
  it('parses typed frames and ignores noise', () => {
    expect(parseCopilotRunFrame('{"type":"run","id":"r1"}')).toEqual({ type: 'run', id: 'r1' })
    expect(parseCopilotRunFrame('')).toBeNull()
    expect(parseCopilotRunFrame('not json')).toBeNull()
    expect(parseCopilotRunFrame('{"foo":1}')).toBeNull()
  })
})

describe('readRunProgress', () => {
  it('accepts a checkpoint and rejects anything else', () => {
    expect(readRunProgress({ events: [], usage: {}, rounds: 0, updatedAt: 1 })).toMatchObject({ rounds: 0 })
    expect(readRunProgress(null)).toBeNull()
    expect(readRunProgress({ events: 'x' })).toBeNull()
  })
})
