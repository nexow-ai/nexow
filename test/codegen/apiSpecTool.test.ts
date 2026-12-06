// @vitest-environment node
//
// The builder's write_api_spec tool.
//
// Two things are worth testing here, and neither is the happy path:
//
//   * a REFUSAL has to teach the model how to fix itself in the same turn, so
//     the message must name every problem and restate the rules that are easy to
//     get wrong. A refusal that just says "invalid" costs a whole round.
//
//   * the tool must be reachable from every executor. It is dispatched inside
//     runWidgetToolLoop rather than in the four executors' own dispatchers, and
//     the test that matters is that none of those dispatchers has to know about
//     it — asserted here by checking the tool is NOT in the static toolset that
//     each executor switches on.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { applyApiSpecTool, WRITE_API_SPEC_TOOL } from '~/codegen/apiSpecTool'
import { WIDGET_CHAT_TOOLS } from '~/codegen/widgetToolLoop'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'

const GOOD: WidgetApiSpec = {
  version: 1,
  controllers: [{
    name: 'quotes',
    endpoints: [{
      name: 'latest',
      method: 'GET',
      auth: 'public',
      ttlSeconds: 300,
      params: [{ name: 'symbol', type: 'string', required: true, enum: ['EUR_USD'] }],
      steps: [{
        op: 'venue', as: 'c', method: 'history', venue: 'oanda',
        params: { symbol: { $ref: 'input.symbol' } }
      }]
    }]
  }]
}

describe('applyApiSpecTool', () => {
  it('accepts a valid spec and hands it back for persistence', () => {
    const out = applyApiSpecTool({ spec: GOOD })
    expect(out.spec).toBeDefined()
    expect(out.message).toMatch(/accepted/)
    expect(out.message).toMatch(/GET quotes\/latest \(public\)/)
  })

  it('tells the model that declaring is not publishing', () => {
    // Otherwise it reports "your API is live" and the user believes it.
    expect(applyApiSpecTool({ spec: GOOD }).message).toMatch(/publishing it there/i)
  })

  it('refuses with no spec at all', () => {
    expect(applyApiSpecTool({}).spec).toBeUndefined()
    expect(applyApiSpecTool({}).message).toMatch(/needs a `spec`/)
  })

  it('never throws on junk', () => {
    for (const junk of [null, 7, 'x', [], { spec: 'nope' }, { spec: [] }]) {
      expect(() => applyApiSpecTool(junk as never)).not.toThrow()
    }
    expect(applyApiSpecTool({ spec: { version: 9 } }).spec).toBeUndefined()
  })

  it('lists EVERY problem, so one round can fix them all', () => {
    const bad = {
      version: 1,
      controllers: [{
        name: 'BAD NAME',
        endpoints: [{ name: 'X', method: 'PUT', auth: 'admin', steps: [] }]
      }]
    }
    const message = applyApiSpecTool({ spec: bad }).message
    expect(message.split('\n').filter((l) => l.startsWith('- ')).length).toBeGreaterThan(2)
  })

  it('restates the rules a model most often gets wrong', () => {
    const message = applyApiSpecTool({ spec: { version: 1, controllers: 'x' } }).message
    expect(message).toMatch(/enum/)
    expect(message).toMatch(/fixed values/)
    expect(message).toMatch(/literal/)
    expect(message).toMatch(/GET cannot write/)
    expect(message).toMatch(/cannot be cached/)
  })

  it('reports a venue-param hole as a fixable instruction, not a rejection', () => {
    const leaky = structuredClone(GOOD) as WidgetApiSpec
    leaky.controllers[0]!.endpoints[0]!.params = [{ name: 'symbol', type: 'string', required: true }]
    const out = applyApiSpecTool({ spec: leaky })
    expect(out.spec).toBeUndefined()
    expect(out.message).toMatch(/must list the values it accepts/)
  })
})

describe('the tool is armed in ONE place, not four', () => {
  it('is absent from the static chat toolset each executor switches on', () => {
    // If it were here, every executor's dispatcher would need a case for it, and
    // the one that was missed would answer "Unknown tool: write_api_spec" — a
    // build that looks successful with an empty API tab and no error anywhere.
    expect(WIDGET_CHAT_TOOLS.map((t) => t.name)).not.toContain('write_api_spec')
  })

  it('is dispatched inside the shared loop, before the executor is consulted', () => {
    // The loop's tool dispatch (executeOne) lives in toolLoop/dispatch.ts.
    const loop = readFileSync('app/codegen/toolLoop/dispatch.ts', 'utf8')
    const dispatch = loop.indexOf("name === 'write_api_spec'")
    // The executor call now carries a call context ({ toolUseId }), so match the prefix.
    const delegate = loop.indexOf('await opts.executeTool(name, input')
    expect(dispatch).toBeGreaterThan(-1)
    expect(delegate).toBeGreaterThan(-1)
    expect(dispatch).toBeLessThan(delegate)
  })

  it('is only offered when the caller can persist the result', async () => {
    // A build that cannot save a spec must not invite the model to write one.
    const { widgetRequestBase } = await import('~/codegen/widgetToolLoop')
    const names = (apiSpec: boolean) =>
      (widgetRequestBase({ model: 'm', system: 's', tools: [], apiSpec }).tools ?? []).map((t) => (t as { name: string }).name)
    expect(names(false)).not.toContain('write_api_spec')
    expect(names(true)).toContain('write_api_spec')
  })

  it('has a schema the model can fill in', () => {
    expect(WRITE_API_SPEC_TOOL.name).toBe('write_api_spec')
    expect(WRITE_API_SPEC_TOOL.input_schema.required).toEqual(['spec'])
  })
})

describe('the system prompt documents it', () => {
  const prompt = WIDGET_CONTRACT_PROMPT

  it('has its own section naming the tool', () => {
    expect(prompt).toContain("THIS WIDGET'S OWN HTTP API (write_api_spec)")
  })

  it('states the URL shape and every step op', () => {
    expect(prompt).toContain('/<username>/api/widgets/<slug>/<controller>/<endpoint>')
    for (const op of ['venue', 'http', 'records.query', 'records.put', 'records.delete', 'transform']) {
      expect(prompt).toContain(`op:'${op}'`)
    }
  })

  it('states the three tiers', () => {
    for (const tier of ['public', 'user', 'owner']) {
      expect(prompt).toContain(`\`${tier}\``)
    }
  })
})
