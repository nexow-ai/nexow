// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  parseAssistantOptions,
  connectedSummary,
  buildChatTurn,
  lintWidgetCode,
  hasNamedExport,
  WIDGET_CHAT_SYSTEM,
  WIDGET_CONTRACT_PROMPT,
  WIDGET_STARTER_TEMPLATE,
  type GenProvider
} from '~/codegen/widgetPrompt'

const provider = (p: Partial<GenProvider> & { id: string; connected: boolean }): GenProvider => ({
  name: p.id,
  ...p
})

describe('parseAssistantOptions', () => {
  it('splits a trailing Options line into buttons and strips it from the message', () => {
    const { content, options } = parseAssistantOptions('Which source should I use?\nOptions: OANDA · Binance · Both')
    expect(content).toBe('Which source should I use?')
    expect(options).toEqual(['OANDA', 'Binance', 'Both'])
  })

  it('accepts comma, pipe and slash separators', () => {
    expect(parseAssistantOptions('x\nOptions: A, B').options).toEqual(['A', 'B'])
    expect(parseAssistantOptions('x\nOptions: A | B | C').options).toEqual(['A', 'B', 'C'])
    expect(parseAssistantOptions('x\nOptions: A / B').options).toEqual(['A', 'B'])
  })

  it('ignores a single option or an Options mention that is not the final line', () => {
    expect(parseAssistantOptions('Options: only').options).toEqual([])
    expect(parseAssistantOptions('Options: A · B\nthen more prose').options).toEqual([])
  })

  it('caps at four options', () => {
    expect(parseAssistantOptions('x\nOptions: a · b · c · d · e').options).toHaveLength(4)
  })

  it('leaves a plain reply untouched', () => {
    const r = parseAssistantOptions('Built a candlestick chart for you.')
    expect(r.content).toBe('Built a candlestick chart for you.')
    expect(r.options).toEqual([])
  })

  it('tolerates trailing whitespace/blank lines after the Options line', () => {
    const r = parseAssistantOptions('Pick one\nOptions: A · B\n\n')
    expect(r.content).toBe('Pick one')
    expect(r.options).toEqual(['A', 'B'])
  })
})

describe('connectedSummary', () => {
  it('lists only the connected venues, id (Name) form', () => {
    const s = connectedSummary([
      provider({ id: 'oanda', name: 'OANDA', connected: true }),
      provider({ id: 'binance', name: 'Binance', connected: false })
    ])
    expect(s).toContain('oanda (OANDA)')
    expect(s).not.toContain('binance')
  })

  it('nudges to connect when nothing is connected', () => {
    expect(connectedSummary([])).toMatch(/no data connections/i)
    expect(connectedSummary([provider({ id: 'x', connected: false })])).toMatch(/no data connections/i)
  })
})

describe('buildChatTurn', () => {
  it('prepends the connected summary and carries the user message', () => {
    const turn = buildChatTurn({
      text: 'a BTC candlestick chart',
      providers: [provider({ id: 'binance', name: 'Binance', connected: true })]
    })
    expect(turn).toContain('Connected data connections')
    expect(turn).toContain('New request:\na BTC candlestick chart')
  })
})

describe('WIDGET_STARTER_TEMPLATE', () => {
  it('is a valid, lint-clean render() module (renders as-is if saved)', () => {
    expect(hasNamedExport(WIDGET_STARTER_TEMPLATE, 'render')).toBe(true)
    // No render export gap, no syntax error, no unknown-provider reference.
    expect(lintWidgetCode(WIDGET_STARTER_TEMPLATE, [])).toEqual([])
  })
})

describe('WIDGET_CHAT_SYSTEM', () => {
  it('extends the widget contract with the conversation-mode override', () => {
    expect(WIDGET_CHAT_SYSTEM.startsWith(WIDGET_CONTRACT_PROMPT)).toBe(true)
    expect(WIDGET_CHAT_SYSTEM).toContain('CONVERSATION MODE')
    expect(WIDGET_CHAT_SYSTEM).toContain('write_widget')
  })
})
