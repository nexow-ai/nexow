// @vitest-environment node
//
// Planning a publish. The property under test is the one that makes a published
// endpoint a CONTRACT rather than a live lookup: which credential an endpoint
// spends is decided here, once, and frozen into the row — so a later change to
// the author's connections cannot silently re-point a URL a stranger is calling.
//
// The refusals matter more than the successes. Guessing which of two broker
// connections a public endpoint reads from is not a convenience; it is choosing
// someone's account for them.

import { describe, it, expect } from 'vitest'
import {
  planApiPublish,
  resolveStepConnection,
  publishConsequences,
  type PublishConnection,
  holdCredentialedEndpoints
} from '~/widgets/apiPublish'
import type { WidgetApiSpec } from '~/widgets/apiSpec'

const OANDA: PublishConnection = { id: 'c1', venueId: 'oanda' }
const OANDA_2: PublishConnection = { id: 'c2', venueId: 'oanda' }
const CLICKHOUSE: PublishConnection = { id: 'c3', venueId: 'clickhouse' }

function spec(over: Partial<WidgetApiSpec> = {}): WidgetApiSpec {
  return {
    version: 1,
    controllers: [{
      name: 'quotes',
      endpoints: [{
        name: 'history',
        method: 'GET',
        auth: 'public',
        ttlSeconds: 300,
        // Enumerated because it reaches a venue step on the author's key — see
        // checkVenueParams in apiSpec.ts. An unenumerated value here would be an
        // arbitrary read against the author's broker.
        params: [{ name: 'symbol', type: 'string', required: true, enum: ['EUR_USD', 'GBP_USD'] }],
        steps: [
          {
            op: 'venue',
            as: 'candles',
            method: 'history',
            venue: 'oanda',
            params: { symbol: { $ref: 'input.symbol' } }
          }
        ]
      }]
    }],
    ...over
  }
}

describe('resolveStepConnection', () => {
  it('uses the only connection at that venue', () => {
    expect(resolveStepConnection('oanda', undefined, [OANDA, CLICKHOUSE])).toEqual({ id: 'c1' })
  })

  it('honours an explicit connection that is really the author\'s', () => {
    expect(resolveStepConnection('oanda', 'c2', [OANDA, OANDA_2])).toEqual({ id: 'c2' })
  })

  it('refuses a connection id that is not theirs', () => {
    const out = resolveStepConnection('oanda', 'someone-elses', [OANDA])
    expect(out).toHaveProperty('error')
    expect((out as { error: string }).error).toMatch(/not one of yours/)
  })

  it('refuses a connection id belonging to a DIFFERENT venue', () => {
    // The spec says oanda; the id names the author's clickhouse connection.
    // Spending it would be spending the wrong credential.
    const out = resolveStepConnection('oanda', 'c3', [OANDA, CLICKHOUSE])
    expect(out).toHaveProperty('error')
  })

  it('refuses when the venue is not connected at all', () => {
    const out = resolveStepConnection('oanda', undefined, [CLICKHOUSE])
    expect((out as { error: string }).error).toMatch(/connect oanda/)
  })

  it('REFUSES to guess between two connections at one venue', () => {
    const out = resolveStepConnection('oanda', undefined, [OANDA, OANDA_2])
    expect(out).toHaveProperty('error')
    expect((out as { error: string }).error).toMatch(/say which one/)
  })

  it('takes the default when one is marked', () => {
    expect(resolveStepConnection('oanda', undefined, [OANDA, { ...OANDA_2, isDefault: true }]))
      .toEqual({ id: 'c2' })
  })
})

describe('planApiPublish', () => {
  it('stamps the resolved connection into the venue step', () => {
    const plan = planApiPublish(spec(), [OANDA])
    expect(plan.ok).toBe(true)
    const step = plan.rows[0]!.steps[0] as { op: string; connection?: string }
    expect(step.op).toBe('venue')
    expect(step.connection).toBe('c1')
  })

  it('reports the venues and connections the author is committing', () => {
    const plan = planApiPublish(spec(), [OANDA])
    expect(plan.venues).toEqual(['oanda'])
    expect(plan.connections.map((c) => c.id)).toEqual(['c1'])
    expect(plan.publicEndpoints).toBe(1)
    expect(plan.writes).toBe(false)
  })

  it('publishes NOTHING when one endpoint cannot be backed', () => {
    // A partial publish would leave a live API missing a piece the author
    // believes is there.
    const plan = planApiPublish(spec(), [])
    expect(plan.ok).toBe(false)
    expect(plan.rows).toEqual([])
    expect(plan.issues[0]!.at).toBe('quotes/history')
  })

  it('refuses an invalid spec without attempting to resolve anything', () => {
    const plan = planApiPublish({ version: 1, controllers: 'nope' }, [OANDA])
    expect(plan.ok).toBe(false)
    expect(plan.issues.length).toBeGreaterThan(0)
  })

  it('bakes the widget-wide floor into each row, not just the spec', () => {
    // The server gates on the ROW; re-deriving the floor at request time from
    // two columns would be a second place for it to be got wrong.
    const plan = planApiPublish(spec({ minimumAuth: 'user' }), [OANDA])
    expect(plan.rows[0]!.auth).toBe('user')
    expect(plan.publicEndpoints).toBe(0)
  })

  it('drops an audience that its tier makes meaningless', () => {
    const raw = spec()
    raw.controllers[0]!.endpoints[0]!.auth = 'public'
    const plan = planApiPublish(raw, [OANDA])
    expect(plan.rows[0]!.audience).toBe('everyone')
    expect(plan.rows[0]!.audienceTag).toBeNull()
  })

  it('forces ttl to 0 on a POST', () => {
    const raw: WidgetApiSpec = {
      version: 1,
      controllers: [{
        name: 'notes',
        endpoints: [{
          name: 'add',
          method: 'POST',
          auth: 'user',
          params: [{ name: 'text', type: 'string', required: true }],
          steps: [{
            op: 'records.put', as: 'saved', collection: 'notes',
            data: { text: { $ref: 'input.text' } }
          }]
        }]
      }]
    }
    const plan = planApiPublish(raw, [])
    expect(plan.ok).toBe(true)
    expect(plan.rows[0]!.ttlSeconds).toBe(0)
    expect(plan.writes).toBe(true)
  })

  it('needs no connections for a spec that reads none', () => {
    const raw: WidgetApiSpec = {
      version: 1,
      controllers: [{
        name: 'meta',
        endpoints: [{
          name: 'ping',
          method: 'GET',
          auth: 'public',
          steps: [{ op: 'transform', as: 'out', from: { ok: true }, pipeline: [] }]
        }]
      }]
    }
    const plan = planApiPublish(raw, [])
    expect(plan.ok).toBe(true)
    expect(plan.venues).toEqual([])
  })
})

describe('the venue-param rule reaches the publish path', () => {
  it('refuses to plan a publish whose venue param is not enumerated', () => {
    const raw = spec()
    raw.controllers[0]!.endpoints[0]!.params = [{ name: 'symbol', type: 'string', required: true }]
    const plan = planApiPublish(raw, [OANDA])
    expect(plan.ok).toBe(false)
    expect(plan.issues.map((i) => i.message).join(' ')).toMatch(/must list the values it accepts/)
  })

  it('refuses a venue param taken from an earlier step rather than a declared input', () => {
    const raw = spec()
    raw.controllers[0]!.endpoints[0]!.steps = [
      { op: 'transform', as: 'pick', from: { s: 'EUR_USD' }, pipeline: [] },
      {
        op: 'venue', as: 'candles', method: 'history', venue: 'oanda',
        params: { symbol: { $ref: 'steps.pick.s' } }
      }
    ]
    const plan = planApiPublish(raw, [OANDA])
    expect(plan.ok).toBe(false)
    expect(plan.issues.map((i) => i.message).join(' ')).toMatch(/may only come from a declared parameter/)
  })
})

describe('publishConsequences', () => {
  it('names the credential spend first, because it is the consequential one', () => {
    const lines = publishConsequences(planApiPublish(spec(), [OANDA]))
    expect(lines[0]).toMatch(/oanda/)
    expect(lines[0]).toMatch(/never see your keys/)
  })

  it('says how many endpoints need no account', () => {
    expect(publishConsequences(planApiPublish(spec(), [OANDA])).join(' '))
      .toMatch(/1 endpoint can be called by anyone/)
  })

  it('says nothing about writes when there are none', () => {
    expect(publishConsequences(planApiPublish(spec(), [OANDA])).join(' '))
      .not.toMatch(/store data/)
  })

  it('is empty for a plan that commits nothing', () => {
    const plan = planApiPublish({ version: 1, controllers: [] }, [])
    expect(publishConsequences(plan)).toEqual([])
  })
})

describe('holdCredentialedEndpoints — what an automatic publish may open', () => {
  const row = (name: string, auth: string, steps: unknown[]) => ({
    controller: 'c', name, method: 'GET' as const, auth, audience: 'everyone', audienceTag: null, summary: null, params: [], steps: steps as never, respond: null, ttlSeconds: 0
  })
  const venue = { op: 'venue', as: 'a', method: 'account', venue: 'oanda' }
  const records = { op: 'records.query', as: 'r', collection: 'x' }

  it('EXPLOIT: an unattended build must not put the owner\'s account behind a public URL', () => {
    const { rows, held } = holdCredentialedEndpoints([row('balance', 'public', [venue])], [])
    expect(rows[0]!.auth).toBe('owner')
    expect(held).toEqual(['c/balance'])
  })

  it('holds a signed-in tier too: any other account is still not the owner', () => {
    expect(holdCredentialedEndpoints([row('balance', 'user', [venue])], []).rows[0]!.auth).toBe('owner')
  })

  it('leaves an endpoint that spends no credential alone', () => {
    const { rows, held } = holdCredentialedEndpoints([row('list', 'public', [records])], [])
    expect(rows[0]!.auth).toBe('public')
    expect(held).toEqual([])
  })

  it('does not close again what the owner already opened', () => {
    const { rows, held } = holdCredentialedEndpoints([row('balance', 'public', [venue])], [{ controller: 'c', name: 'balance', auth: 'public' }])
    expect(rows[0]!.auth).toBe('public')
    expect(held).toEqual([])
  })

  it('EXPLOIT: approval of one tier is not approval of a wider one', () => {
    const { rows } = holdCredentialedEndpoints([row('balance', 'public', [venue])], [{ controller: 'c', name: 'balance', auth: 'user' }])
    expect(rows[0]!.auth).toBe('owner')
  })

  it('EXPLOIT: an endpoint held last time stays held, since owner-only is not a yes', () => {
    const { rows } = holdCredentialedEndpoints([row('balance', 'public', [venue])], [{ controller: 'c', name: 'balance', auth: 'owner' }])
    expect(rows[0]!.auth).toBe('owner')
  })
})
