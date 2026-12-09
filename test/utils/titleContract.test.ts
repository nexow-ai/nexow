// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  sanitizeTitle,
  isUsableTitle,
  titleFromPrompt,
  TITLE_REQUEST_OPTIONS,
  resolveWidgetTitle,
  TITLE_MODEL,
  TITLE_SYSTEM_PROMPT
} from '~/codegen/titleContract'

describe('titleContract.sanitizeTitle', () => {
  it('keeps only the first line', () => {
    expect(sanitizeTitle('BTC Candles\nignored second line')).toBe('BTC Candles')
  })

  it('strips wrapping quotes and trailing sentence punctuation (either order)', () => {
    expect(sanitizeTitle('"BTC Price Chart."')).toBe('BTC Price Chart')
    expect(sanitizeTitle('`Volume.`')).toBe('Volume')
    expect(sanitizeTitle('Heatmap!')).toBe('Heatmap')
  })

  it('drops a "Title:" label rather than rejecting the title behind it', () => {
    expect(sanitizeTitle('Title: BTC Chart')).toBe('BTC Chart')
    expect(sanitizeTitle('Name - Funding Rates')).toBe('Funding Rates')
  })

  it('trims surrounding whitespace and hard-caps to 48 chars', () => {
    const long = 'A'.repeat(60)
    expect(sanitizeTitle(`   ${long}   `)).toHaveLength(48)
  })

  it('returns empty string for blank input', () => {
    expect(sanitizeTitle('   ')).toBe('')
  })

  it('rejects a refusal instead of adopting it as the widget name', () => {
    expect(sanitizeTitle('This widget cannot be created')).toBe('')
    expect(sanitizeTitle("I can't help with that request")).toBe('')
    expect(sanitizeTitle('Sorry, that is not something I can build')).toBe('')
    expect(sanitizeTitle('As an AI, I am unable to name this')).toBe('')
  })

  it('rejects a refusal truncated by max_tokens — validation runs before the 48-char cap', () => {
    // Cutting this to 48 chars first would leave a plausible-looking 8-word
    // "title"; validating the whole line is what catches it.
    expect(sanitizeTitle('I cannot create a widget that scrapes private user data')).toBe('')
    expect(sanitizeTitle('Creating this kind of widget is not something that is possible')).toBe('')
  })

  it('rejects conversational lead-ins', () => {
    expect(sanitizeTitle("Sure! Here's a title: BTC Chart")).toBe('')
    expect(sanitizeTitle('Certainly, I can name that for you')).toBe('')
  })

  it('rejects our own placeholder so it is never re-adopted as a real name', () => {
    expect(sanitizeTitle('Widget 4')).toBe('')
    expect(sanitizeTitle('Untitled')).toBe('')
  })

  it('rejects output with no letters', () => {
    expect(sanitizeTitle('---')).toBe('')
    expect(sanitizeTitle('42')).toBe('')
  })

  it('keeps legitimate titles that merely look like a rejected word', () => {
    expect(sanitizeTitle('Surety Bond Tracker')).toBe('Surety Bond Tracker')
    expect(sanitizeTitle('Widget Factory Output')).toBe('Widget Factory Output')
    expect(sanitizeTitle('Note Taking Panel')).toBe('Note Taking Panel')
  })

  it('exposes a fast title model and a non-empty system prompt', () => {
    expect(TITLE_MODEL).toContain('haiku')
    expect(TITLE_SYSTEM_PROMPT.length).toBeGreaterThan(0)
  })

  it('asks for the title in the request language, capitalised as that language does', () => {
    expect(TITLE_SYSTEM_PROMPT).toMatch(/language of the description/i)
    expect(TITLE_SYSTEM_PROMPT).toContain('Contador de clics')
  })

  it('sends every naming call with thinking off', () => {
    expect(TITLE_REQUEST_OPTIONS).toEqual({ thinking: { type: 'disabled' } })
  })

  it('tells the model to name the box rather than judge whether it can be built', () => {
    expect(TITLE_SYSTEM_PROMPT).toMatch(/never reply with a refusal/i)
  })
})

describe('titleContract.isUsableTitle', () => {
  it('accepts a short, subject-shaped title', () => {
    expect(isUsableTitle('BTC Price Chart')).toBe(true)
    expect(isUsableTitle('P&L')).toBe(true)
  })

  it('rejects prose, refusals and placeholders', () => {
    expect(isUsableTitle('a')).toBe(false)
    expect(isUsableTitle('Widget 12')).toBe(false)
    expect(isUsableTitle('one two three four five six seven eight nine')).toBe(false)
    expect(isUsableTitle('I would rather not')).toBe(false)
  })
})

describe('titleContract.titleFromPrompt', () => {
  it('drops the request lead-in and names the subject (English)', () => {
    expect(titleFromPrompt('create a btc price chart')).toBe('Btc Price Chart')
    expect(titleFromPrompt('show me the funding rate heatmap')).toBe('Funding Rate Heatmap')
  })

  it('drops the request lead-in in French and Spanish, accents included', () => {
    expect(titleFromPrompt('crée un graphique du prix du bitcoin')).toBe('Graphique du Prix du Bitcoin')
    expect(titleFromPrompt('muestra el precio de bitcoin')).toBe('Precio de Bitcoin')
  })

  it('drops a Spanish verb that carries its pronoun, and keeps joining words lower-case', () => {
    // The widget that came out named "Hazme Un Contador De Clics" in production.
    expect(titleFromPrompt('Hazme un contador de clics sencillo: un botón grande que suma 1'))
      .toBe('Contador de Clics Sencillo')
    expect(titleFromPrompt('créame un tablero de tareas')).toBe('Tablero de Tareas')
    expect(titleFromPrompt('muéstrame el precio del oro')).toBe('Precio del Oro')
    expect(titleFromPrompt('price of gold and silver')).toBe('Price of Gold and Silver')
  })

  it('preserves short all-caps tickers and normalises shouted words', () => {
    expect(titleFromPrompt('ETH gas fees over 24h')).toBe('ETH Gas Fees Over 24h')
    expect(titleFromPrompt('BITCOIN dominance')).toBe('Bitcoin Dominance')
  })

  it('keeps at most five words and stops at the first sentence', () => {
    expect(titleFromPrompt('open interest by venue. also add a legend and colours'))
      .toBe('Open Interest By Venue')
    expect(titleFromPrompt('one two three four five six seven').split(' ')).toHaveLength(5)
  })

  it('names a widget after a prompt the model would refuse to build', () => {
    expect(titleFromPrompt('scrape gmail inboxes')).toBe('Scrape Gmail Inboxes')
  })

  it('returns empty when the prompt says nothing about a subject', () => {
    expect(titleFromPrompt('   ')).toBe('')
    expect(titleFromPrompt('create a widget')).toBe('')
  })
})

describe('titleContract.resolveWidgetTitle', () => {
  it('prefers the model title when it is usable', () => {
    expect(resolveWidgetTitle('"Volume Profile."', 'btc volume by price')).toBe('Volume Profile')
  })

  it('falls back to the prompt when the model refused', () => {
    expect(resolveWidgetTitle('I cannot create that widget', 'btc funding rates'))
      .toBe('Btc Funding Rates')
  })

  it('returns empty only when neither side yields anything nameable', () => {
    expect(resolveWidgetTitle('Sorry, no', 'make a widget')).toBe('')
  })
})
