// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { WIDGET_CONTRACT_PROMPT, buildGenerationPrompt, widgetTheme } from '~/utils/widgetContract'

const SEP = '\n\n---\n\n'

describe('WIDGET_CONTRACT_PROMPT', () => {
  it('documents the persisted-state API so generated widgets restore selections', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.state')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.setState')
  })
})

describe('widgetTheme', () => {
  it('returns a dark palette when dark', () => {
    const t = widgetTheme(true)
    expect(t.dark).toBe(true)
    expect(t.colors.background).toBe('#0a0a0a')
    expect(t.colors).toHaveProperty('up')
    expect(t.colors).toHaveProperty('down')
  })

  it('returns a light palette when not dark', () => {
    const t = widgetTheme(false)
    expect(t.dark).toBe(false)
    expect(t.colors.background).toBe('#ffffff')
  })

  it('applies overrides over the mode default, ignoring empty fields', () => {
    const t = widgetTheme(true, { up: '#00ff00', background: '', accent: undefined })
    expect(t.colors.up).toBe('#00ff00') // override wins
    expect(t.colors.background).toBe('#0a0a0a') // empty string ignored -> default
    expect(t.colors.accent).toBe('#3b82f6') // undefined ignored -> default
  })
})

describe('buildGenerationPrompt', () => {
  it('returns just the new request when nothing else is provided', () => {
    expect(buildGenerationPrompt({ prompt: 'a gauge' })).toBe('New request:\na gauge')
  })

  it('lists providers with their connection state', () => {
    const out = buildGenerationPrompt({
      prompt: 'p',
      providers: [
        { id: 'oanda', name: 'OANDA', connected: true },
        { id: 'binance', name: 'Binance', connected: false }
      ]
    })
    expect(out).toContain('Data providers available to this user:')
    expect(out).toContain('- oanda (OANDA) — connected')
    expect(out).toContain('- binance (Binance) — NOT connected')
  })

  it('numbers prior prompts oldest-first', () => {
    const out = buildGenerationPrompt({
      prompt: 'p',
      history: [{ prompt: 'first' }, { prompt: 'second' }]
    })
    expect(out).toContain('Earlier prompts for this widget (most recent last):')
    expect(out).toContain('1. first')
    expect(out).toContain('2. second')
  })

  it('includes the previous code with modify instructions', () => {
    const out = buildGenerationPrompt({ prompt: 'p', previousCode: 'export function render(){}' })
    expect(out).toContain('Here is the current widget code.')
    expect(out).toContain('export function render(){}')
  })

  it('orders sections providers → history → previousCode → request, separated by ---', () => {
    const out = buildGenerationPrompt({
      prompt: 'final',
      providers: [{ id: 'oanda', name: 'OANDA', connected: true }],
      history: [{ prompt: 'older' }],
      previousCode: 'CODE'
    })
    const sections = out.split(SEP)
    expect(sections).toHaveLength(4)
    expect(sections[0]).toContain('Data providers')
    expect(sections[1]).toContain('Earlier prompts')
    expect(sections[2]).toContain('CODE')
    expect(sections[3]).toBe('New request:\nfinal')
  })

  it('omits empty sections (no providers/history/previousCode)', () => {
    const out = buildGenerationPrompt({ prompt: 'p', providers: [], history: [] })
    expect(out.split(SEP)).toHaveLength(1)
  })
})
