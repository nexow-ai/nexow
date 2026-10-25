// @vitest-environment node
// A chat turn the server assembles for the mobile app: the same messages the web
// client sends (cached context first, prior turns, then the code tree and the
// request), so the app gets the chat loop — file edits instead of rewrites, and the
// durable build job — without a second copy of the prompt layout.

import { describe, it, expect } from 'vitest'
import { buildChatTurnParts } from '~/codegen/widgetPrompt'
import {
  SINGLE_FILE_NOTE,
  TURN_HISTORY_MAX,
  isWidgetTurn,
  messagesForTurn
} from '../../server/utils/widgetTurn'

describe('messagesForTurn', () => {
  it('matches the web client layout for the same request and code', () => {
    const code = 'export function render(ctx) { ctx.root.textContent = "hi" }'
    const messages = messagesForTurn({ text: 'Make it blue' }, { code })
    const { stable, volatile } = buildChatTurnParts({ text: 'Make it blue', previousCode: code })
    expect(messages[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }]
    })
    expect(messages.at(-1)).toEqual({ role: 'user', content: volatile })
    expect(volatile).toContain(code)
    expect(volatile).toContain('New request:\nMake it blue')
  })

  it('replays prior turns as plain text, capped', () => {
    const history = Array.from({ length: TURN_HISTORY_MAX + 5 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: `turn ${i}`
    }))
    const messages = messagesForTurn({ text: 'again', history: [...history, { role: 'system' as never, content: 'x' }] }, {})
    expect(messages).toHaveLength(TURN_HISTORY_MAX + 2)
    expect(messages[1]).toEqual({ role: history[5]!.role, content: 'turn 5' })
  })

  it('asks a single-file client to keep one module and edit it in place', () => {
    const messages = messagesForTurn({ text: 'Add a chart', singleFile: true }, { code: 'x' })
    expect(messages.at(-1)!.content).toContain(SINGLE_FILE_NOTE)
    expect(SINGLE_FILE_NOTE).toContain('edit_file')
  })

  it('recognises a turn only when it carries a request', () => {
    expect(isWidgetTurn({ text: 'hi' })).toBe(true)
    expect(isWidgetTurn({ text: '  ' })).toBe(false)
    expect(isWidgetTurn(null)).toBe(false)
    expect(isWidgetTurn({ history: [] })).toBe(false)
  })
})

describe('generate route', () => {
  it('turns a `turn` body into chat messages before choosing the mode', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('server/api/widgets/generate.post.ts', 'utf8')
    const turnAt = src.indexOf('await applyWidgetTurn(event, body)')
    const modeAt = src.indexOf('const isChat =')
    expect(turnAt).toBeGreaterThan(0)
    expect(turnAt).toBeLessThan(modeAt)
  })
})

describe('applyWidgetTurn', () => {
  it('builds with the venue context it can read, and without when it cannot', async () => {
    const { applyWidgetTurn } = await import('../../server/utils/turnRequest')
    const providers = [{ id: 'oanda', name: 'OANDA', summary: 'FX', connected: true }]
    const withContext: Record<string, unknown> = { turn: { text: 'EUR/USD' } }
    await applyWidgetTurn({} as never, withContext, { contextFor: async () => ({ providers: providers as never, docIndex: [] }) })
    expect(withContext.messages).toEqual(messagesForTurn({ text: 'EUR/USD' }, {}, { providers: providers as never, docIndex: [] }))
    expect(withContext.providers).toBe(providers)
    expect(withContext.userText).toBe('EUR/USD')

    const without: Record<string, unknown> = { turn: { text: 'a clock' } }
    await applyWidgetTurn({} as never, without, { contextFor: async () => null })
    expect(without.messages).toEqual(messagesForTurn({ text: 'a clock' }, {}))
  })

  it('leaves a body that already carries messages alone', async () => {
    const { applyWidgetTurn } = await import('../../server/utils/turnRequest')
    const body: Record<string, unknown> = { turn: { text: 'x' }, messages: [{ role: 'user', content: 'kept' }] }
    await applyWidgetTurn({} as never, body, { contextFor: async () => { throw new Error('not read') } })
    expect(body.messages).toEqual([{ role: 'user', content: 'kept' }])
  })
})
