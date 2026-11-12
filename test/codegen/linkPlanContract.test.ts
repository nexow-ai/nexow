// The planner is the only thing standing between a sentence and a Link, and the
// model's answer is untrusted input: a hallucinated `targetWidgetId` would become a
// Link pointing at a widget that does not exist — glue code generated against
// nothing, wired into the bus, silently doing nothing forever, with no error for the
// user to act on. parseLinkPlan's job is to make that unrepresentable, so these
// tests are mostly about what it REFUSES.
//
// The prompt builder matters for a smaller reason: the model can only pick an id it
// was shown, so an inventory that renders without ids (or without the scope ordering
// that breaks ties between same-named widgets) makes the planner guess.

import { describe, it, expect } from 'vitest'
import {
  buildLinkPlanPrompt,
  parseLinkPlan,
  type LinkPlanInput
} from '~/codegen/linkPlanContract'

function input(over: Partial<LinkPlanInput> = {}): LinkPlanInput {
  return {
    request: 'when I pick a symbol here, load it in the chart',
    self: { id: 'w1', title: 'Watchlist' },
    widgets: [
      { id: 'w2', title: 'Chart', scope: 'screen', summary: 'Candlestick chart' },
      { id: 'w3', title: 'News', scope: 'workspace' }
    ],
    sources: [
      { kind: 'bot', id: 'bot-1', title: 'Price Alert' },
      { kind: 'connection', id: 'binance', title: 'Binance' }
    ],
    ...over
  }
}

const json = (o: unknown) => JSON.stringify(o)

describe('buildLinkPlanPrompt', () => {
  it('renders every candidate with the id the model must copy back', () => {
    const prompt = buildLinkPlanPrompt(input())

    expect(prompt).toContain('id: w2')
    expect(prompt).toContain('id: w3')
    expect(prompt).toContain('id: bot-1')
    expect(prompt).toContain('id: binance')
  })

  it('carries the scope and summary that break ties between similar widgets', () => {
    const prompt = buildLinkPlanPrompt(input())

    expect(prompt).toContain('[scope: screen]')
    expect(prompt).toContain('Candlestick chart')
  })

  it('says outright when there is nothing to pick, rather than rendering a blank list', () => {
    const prompt = buildLinkPlanPrompt(input({ widgets: [], sources: [] }))

    expect(prompt).toContain('no other widget')
    expect(prompt).toContain('no usable connection or deployed backend')
  })

  it('includes the request and this widget so the model knows which side is which', () => {
    const prompt = buildLinkPlanPrompt(input())

    expect(prompt).toContain('"Watchlist" (id: w1)')
    expect(prompt).toContain('when I pick a symbol here, load it in the chart')
  })
})

describe('parseLinkPlan', () => {
  describe('link plans', () => {
    it('accepts a well-formed plan naming a real widget', () => {
      const plan = parseLinkPlan(
        json({
          action: 'link',
          targetWidgetId: 'w2',
          bidirectional: true,
          title: 'Sync symbol',
          instruction: 'Send the selected symbol to the chart and back.'
        }),
        input()
      )

      expect(plan).toEqual({
        action: 'link',
        targetWidgetId: 'w2',
        bidirectional: true,
        title: 'Sync symbol',
        instruction: 'Send the selected symbol to the chart and back.'
      })
    })

    it('tolerates code fences and surrounding prose around the JSON', () => {
      const raw = 'Sure!\n```json\n' + json({
        action: 'link',
        targetWidgetId: 'w2',
        bidirectional: false,
        title: 'Load symbol',
        instruction: 'Forward the symbol.'
      }) + '\n```'

      expect(parseLinkPlan(raw, input())).toMatchObject({ action: 'link', targetWidgetId: 'w2' })
    })

    it('refuses a hallucinated widget id instead of creating a link to nothing', () => {
      const plan = parseLinkPlan(
        json({ action: 'link', targetWidgetId: 'w-nope', bidirectional: false, title: 'X', instruction: 'Do it.' }),
        input()
      )

      expect(plan.action).toBe('unsupported')
    })

    it('refuses a plan that links this widget to itself', () => {
      const plan = parseLinkPlan(
        json({ action: 'link', targetWidgetId: 'w1', bidirectional: false, title: 'X', instruction: 'Do it.' }),
        input()
      )

      expect(plan.action).toBe('unsupported')
    })

    it('refuses a plan with no instruction for the generator to act on', () => {
      const plan = parseLinkPlan(
        json({ action: 'link', targetWidgetId: 'w2', bidirectional: false, title: 'X', instruction: '  ' }),
        input()
      )

      expect(plan.action).toBe('unsupported')
    })

    it('treats anything but an explicit true as one-way', () => {
      const plan = parseLinkPlan(
        json({ action: 'link', targetWidgetId: 'w2', bidirectional: 'yes', title: 'X', instruction: 'Do it.' }),
        input()
      )

      expect(plan).toMatchObject({ action: 'link', bidirectional: false })
    })

    // The default name is the caller's to localize (links.nl.newWire); baking an English
    // one in here is what showed Spanish users "New wire".
    it('leaves an unnamed plan untitled for the caller to name', () => {
      const plan = parseLinkPlan(
        json({ action: 'link', targetWidgetId: 'w2', bidirectional: false, title: '', instruction: 'Do it.' }),
        input()
      )

      expect(plan).toMatchObject({ action: 'link', title: '' })
    })
  })

  describe('attach plans', () => {
    it('accepts sources that exist in the inventory', () => {
      const plan = parseLinkPlan(
        json({
          action: 'attach',
          sources: [{ kind: 'bot', id: 'bot-1' }, { kind: 'connection', id: 'binance' }],
          instruction: 'Use Binance data and react to the alert.'
        }),
        input()
      )

      expect(plan).toEqual({
        action: 'attach',
        sources: [{ kind: 'bot', id: 'bot-1' }, { kind: 'connection', id: 'binance' }],
        instruction: 'Use Binance data and react to the alert.'
      })
    })

    it('drops a source whose kind does not match the one in the inventory', () => {
      const plan = parseLinkPlan(
        json({
          action: 'attach',
          sources: [{ kind: 'agent', id: 'bot-1' }, { kind: 'bot', id: 'bot-1' }],
          instruction: 'React to the alert.'
        }),
        input()
      )

      expect(plan).toMatchObject({ sources: [{ kind: 'bot', id: 'bot-1' }] })
    })

    it('refuses an attach plan whose every source was invented', () => {
      const plan = parseLinkPlan(
        json({ action: 'attach', sources: [{ kind: 'bot', id: 'ghost' }], instruction: 'React.' }),
        input()
      )

      expect(plan.action).toBe('unsupported')
    })
  })

  describe('refusals', () => {
    it('passes the model\'s own reason through so the user learns what is missing', () => {
      const plan = parseLinkPlan(
        json({ action: 'unsupported', reason: 'There is no chart widget on this account.' }),
        input()
      )

      expect(plan).toEqual({ action: 'unsupported', reason: 'There is no chart widget on this account.' })
    })

    it('degrades unparseable output to a refusal rather than throwing', () => {
      const plan = parseLinkPlan('I am afraid I cannot do that.', input())

      expect(plan).toMatchObject({ action: 'unsupported', code: 'no_plan' })
    })

    it('degrades an unknown action to a refusal', () => {
      const plan = parseLinkPlan(json({ action: 'delete-everything' }), input())

      expect(plan).toMatchObject({ action: 'unsupported', code: 'no_plan' })
    })

    // The parser's own refusals carry a code for the UI to translate; the model's own
    // reason (already in the user's language) carries none.
    it('codes each of its own refusals so the UI can translate them', () => {
      expect(parseLinkPlan(json({ action: 'unsupported' }), input())).toMatchObject({ code: 'not_a_wire' })
      expect(parseLinkPlan(json({ action: 'link', targetWidgetId: 'ghost', instruction: 'x' }), input())).toMatchObject({ code: 'no_widget' })
      expect(parseLinkPlan(json({ action: 'attach', sources: [], instruction: 'x' }), input())).toMatchObject({ code: 'no_source' })
    })
  })
})
