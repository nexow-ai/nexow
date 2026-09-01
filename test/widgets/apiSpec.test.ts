// @vitest-environment node
//
// The widget API contract. This module is the gate every published endpoint
// passes through, so the tests are written as REFUSALS first: the interesting
// property is not that a good spec validates, it is that the specific bad ones
// cannot.
//
// Four rules from the module header, each with its own block below:
//   1. no step invents reach       — the venue whitelist
//   2. every value is a literal or a ref  — no expressions, no interpolation
//   3. everything is bounded before it runs
//   4. the tier is on the endpoint  — and destructive steps are owner-only

import { describe, it, expect } from 'vitest'
import {
  validateApiSpec,
  effectiveAuth,
  flattenEndpoints,
  endpointUrl,
  usesOwnerCredentials,
  specVenues,
  specCollections,
  emptyApiSpec,
  parseRefPath,
  isRef,
  API_AUTH_TIERS,
  MAX_STEPS,
  MAX_ENDPOINTS,
  MAX_CONTROLLERS,
  MAX_ENUM_VALUES,
  MAX_QUERY_ROWS,
  isCallerDependent,
  type WidgetApiSpec,
  type WidgetApiEndpoint
} from '~/widgets/apiSpec'
import { PUBLISHABLE_DATA_METHODS, BLOCKED_DATA_METHODS } from '~/widgets/dataSignature'

// ── helpers ──────────────────────────────────────────────────────────────────

function endpoint(over: Partial<WidgetApiEndpoint> = {}): WidgetApiEndpoint {
  return {
    name: 'latest',
    method: 'GET',
    auth: 'public',
    steps: [{ op: 'transform', as: 'out', from: { hello: 'world' }, pipeline: [] }],
    ...over
  } as WidgetApiEndpoint
}

function spec(endpoints: WidgetApiEndpoint[], over: Partial<WidgetApiSpec> = {}): unknown {
  return {
    version: 1,
    controllers: [{ name: 'quotes', endpoints }],
    ...over
  }
}

function messages(raw: unknown): string {
  return validateApiSpec(raw).issues.map((i) => `${i.at}: ${i.message}`).join('\n')
}

// ── the happy path, so the refusals below mean something ─────────────────────

describe('a well-formed spec', () => {
  const good = spec([
    endpoint({
      name: 'history',
      method: 'GET',
      auth: 'public',
      ttlSeconds: 300,
      params: [
        { name: 'symbol', type: 'string', required: true, enum: ['EUR_USD', 'GBP_USD'] },
        { name: 'interval', type: 'string', default: 'H1', enum: ['H1', 'H4'] }
      ],
      steps: [
        {
          op: 'venue',
          as: 'candles',
          method: 'history',
          venue: 'oanda',
          params: { symbol: { $ref: 'input.symbol' }, interval: { $ref: 'input.interval' } }
        },
        {
          op: 'transform',
          as: 'out',
          from: { $ref: 'steps.candles' },
          pipeline: [{ op: 'pick', fields: ['time', 'close'] }, { op: 'limit', count: 100 }]
        }
      ],
      respond: 'out'
    }),
    endpoint({
      name: 'submit',
      method: 'POST',
      auth: 'user',
      params: [{ name: 'note', type: 'string', required: true, maxLength: 280 }],
      steps: [
        {
          op: 'records.put',
          as: 'saved',
          collection: 'notes',
          data: { note: { $ref: 'input.note' }, at: { $ref: 'now' } }
        }
      ]
    })
  ])

  it('validates', () => {
    const result = validateApiSpec(good)
    expect(messages(good)).toBe('')
    expect(result.ok).toBe(true)
    expect(result.spec).toBeDefined()
  })

  it('flattens into URL-ordered endpoints carrying their controller', () => {
    const flat = flattenEndpoints(validateApiSpec(good).spec!)
    expect(flat.map((f) => f.path)).toEqual(['quotes/history', 'quotes/submit'])
    expect(flat[0]!.auth).toBe('public')
  })

  it('reports the venues and collections it touches', () => {
    const parsed = validateApiSpec(good).spec!
    expect(usesOwnerCredentials(parsed)).toBe(true)
    expect(specVenues(parsed)).toEqual(['oanda'])
    expect(specCollections(parsed)).toEqual(['notes'])
  })

  it('an empty spec is valid and claims nothing', () => {
    const empty = emptyApiSpec()
    expect(validateApiSpec(empty).ok).toBe(true)
    expect(usesOwnerCredentials(empty)).toBe(false)
    expect(flattenEndpoints(empty)).toEqual([])
  })
})

// ── rule 1: no step invents reach ────────────────────────────────────────────

describe('rule 1 — a step cannot reach past the publishable whitelist', () => {
  it.each([...BLOCKED_DATA_METHODS])('refuses a venue step calling %s', (method) => {
    const raw = spec([
      endpoint({ steps: [{ op: 'venue', as: 'x', method: method as never, venue: 'oanda' }] })
    ])
    expect(validateApiSpec(raw).ok).toBe(false)
    expect(messages(raw)).toMatch(/cannot be published/)
  })

  it.each([...PUBLISHABLE_DATA_METHODS])('allows %s', (method) => {
    const raw = spec([
      endpoint({ steps: [{ op: 'venue', as: 'x', method, venue: 'oanda' }] })
    ])
    expect(validateApiSpec(raw).ok).toBe(true)
  })

  it('refuses a step op it does not know', () => {
    const raw = spec([endpoint({ steps: [{ op: 'shell', as: 'x' } as never] })])
    expect(messages(raw)).toMatch(/unknown step/)
  })

  it('refuses a transform op it does not know', () => {
    const raw = spec([
      endpoint({ steps: [{ op: 'transform', as: 'x', from: [], pipeline: [{ op: 'eval' } as never] }] })
    ])
    expect(messages(raw)).toMatch(/unknown transform/)
  })
})

// ── rule 2: literals and refs only ───────────────────────────────────────────

describe('rule 2 — values are literals or refs, and refs point somewhere real', () => {
  it('accepts the four roots and rejects anything else', () => {
    expect(parseRefPath('input.symbol')).toEqual(['input', 'symbol'])
    expect(parseRefPath('steps.a.rows.0')).toEqual(['steps', 'a', 'rows', '0'])
    expect(parseRefPath('caller.id')).toEqual(['caller', 'id'])
    expect(parseRefPath('now')).toEqual(['now'])
    expect(parseRefPath('process.env')).toBeNull()
    expect(parseRefPath('globalThis')).toBeNull()
  })

  it('refuses traversal, wildcards and an empty path', () => {
    for (const bad of ['input..symbol', 'input.*', '../input', '', 'input.sym-bol']) {
      expect(parseRefPath(bad)).toBeNull()
    }
  })

  it('refuses `now` with a path under it', () => {
    expect(parseRefPath('now.ms')).toBeNull()
  })

  it('caps ref depth', () => {
    expect(parseRefPath('steps.a.b.c.d.e.f.g.h.i')).toBeNull()
  })

  it('isRef only matches the { $ref } shape', () => {
    expect(isRef({ $ref: 'now' })).toBe(true)
    expect(isRef({ ref: 'now' })).toBe(false)
    expect(isRef(['$ref'])).toBe(false)
    expect(isRef(null)).toBe(false)
  })

  it('refuses a ref to a step defined LATER', () => {
    const raw = spec([
      endpoint({
        steps: [
          { op: 'transform', as: 'a', from: { $ref: 'steps.b' }, pipeline: [] },
          { op: 'transform', as: 'b', from: [], pipeline: [] }
        ]
      })
    ])
    expect(messages(raw)).toMatch(/'b' is not defined before this one/)
  })

  it('refuses a ref to a step that does not exist at all', () => {
    const raw = spec([
      endpoint({ steps: [{ op: 'transform', as: 'a', from: { $ref: 'steps.ghost' }, pipeline: [] }] })
    ])
    expect(messages(raw)).toMatch(/'ghost' is not defined/)
  })

  it('refuses two steps binding the same name', () => {
    const raw = spec([
      endpoint({
        steps: [
          { op: 'transform', as: 'a', from: [], pipeline: [] },
          { op: 'transform', as: 'a', from: [], pipeline: [] }
        ]
      })
    ])
    expect(messages(raw)).toMatch(/already bound/)
  })

  it('refuses an input ref naming an undeclared parameter', () => {
    const raw = spec([
      endpoint({
        params: [{ name: 'ticker', type: 'string' }],
        steps: [{ op: 'venue', as: 'v', method: 'history', venue: 'oanda', params: { symbol: { $ref: 'input.symbol' } } }]
      })
    ])
    expect(messages(raw)).toMatch(/undeclared parameter/)
  })

  it('refuses respond naming a step nothing binds', () => {
    const raw = spec([endpoint({ respond: 'nope' })])
    expect(messages(raw)).toMatch(/which no step binds/)
  })
})

// ── rule 3: bounded before it runs ───────────────────────────────────────────

describe('rule 3 — every dimension is bounded', () => {
  it('caps steps per endpoint', () => {
    const steps = Array.from({ length: MAX_STEPS + 1 }, (_, i) => ({
      op: 'transform' as const, as: `s${i}`, from: [], pipeline: []
    }))
    expect(messages(spec([endpoint({ steps })]))).toMatch(/at most \d+ steps/)
  })

  it('caps total endpoints across controllers', () => {
    const controllers = Array.from({ length: 4 }, (_, c) => ({
      name: `c${c}`,
      endpoints: Array.from({ length: 9 }, (_, e) => endpoint({ name: `e${e}` }))
    }))
    const raw = { version: 1, controllers }
    expect(controllers.length * 9).toBeGreaterThan(MAX_ENDPOINTS)
    expect(messages(raw)).toMatch(/at most \d+ endpoints/)
  })

  it('caps controllers', () => {
    const controllers = Array.from({ length: MAX_CONTROLLERS + 1 }, (_, c) => ({
      name: `c${c}`,
      endpoints: [endpoint()]
    }))
    expect(messages({ version: 1, controllers })).toMatch(/at most \d+ controllers/)
  })

  it('caps enum size', () => {
    const raw = spec([
      endpoint({
        params: [{
          name: 'sym',
          type: 'string',
          enum: Array.from({ length: MAX_ENUM_VALUES + 1 }, (_, i) => `S${i}`)
        }]
      })
    ])
    expect(messages(raw)).toMatch(/at most \d+ values/)
  })

  it('caps a query limit', () => {
    const raw = spec([
      endpoint({ steps: [{ op: 'records.query', as: 'r', collection: 'notes', limit: MAX_QUERY_ROWS + 1 }] })
    ])
    expect(messages(raw)).toMatch(/limit must be/)
  })

  it('caps ttlSeconds and refuses a cached POST', () => {
    expect(messages(spec([endpoint({ ttlSeconds: 999_999 })]))).toMatch(/ttlSeconds must be/)
    expect(messages(spec([endpoint({
      method: 'POST',
      auth: 'user',
      ttlSeconds: 60,
      steps: [{ op: 'records.put', as: 'w', collection: 'notes', data: {} }]
    })]))).toMatch(/cannot be cached/)
  })
})

// ── rule 4: the tier is on the endpoint ──────────────────────────────────────

describe('rule 4 — auth tiers', () => {
  it('orders tiers and takes the stricter', () => {
    expect(effectiveAuth('public', 'user')).toBe('user')
    expect(effectiveAuth('owner', 'user')).toBe('owner')
    expect(effectiveAuth('public', 'public')).toBe('public')
  })

  it('a widget-wide floor raises every endpoint and cannot be undone by one', () => {
    const raw = spec([endpoint({ auth: 'public' })], { minimumAuth: 'user' })
    const flat = flattenEndpoints(validateApiSpec(raw).spec!)
    expect(flat[0]!.auth).toBe('user')
  })

  it.each([...API_AUTH_TIERS])('accepts tier %s', (auth) => {
    expect(validateApiSpec(spec([endpoint({ auth })])).ok).toBe(true)
  })

  it('refuses an unknown tier', () => {
    expect(messages(spec([endpoint({ auth: 'admin' as never })]))).toMatch(/auth must be one of/)
  })

  it('refuses records.delete on anything but an owner endpoint', () => {
    const raw = spec([
      endpoint({
        name: 'wipe',
        method: 'POST',
        auth: 'user',
        steps: [{ op: 'records.delete', as: 'd', collection: 'notes', id: 'x' }]
      })
    ])
    expect(messages(raw)).toMatch(/only appear on an owner-only endpoint/)
  })

  it('allows records.delete on an owner endpoint', () => {
    const raw = spec([
      endpoint({
        name: 'wipe',
        method: 'POST',
        auth: 'owner',
        steps: [{ op: 'records.delete', as: 'd', collection: 'notes', id: 'x' }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(true)
  })

  it('refuses an audience on a tier where it means nothing', () => {
    expect(messages(spec([endpoint({ auth: 'public', audience: 'friends' })])))
      .toMatch(/only applies when auth is 'user'/)
    expect(messages(spec([endpoint({ auth: 'owner', audience: 'friends' })])))
      .toMatch(/only applies when auth is 'user'/)
  })

  it('requires a tag for friend_tag', () => {
    expect(messages(spec([endpoint({ auth: 'user', audience: 'friend_tag' })])))
      .toMatch(/needs an audienceTag/)
  })
})

// ── HTTP semantics ───────────────────────────────────────────────────────────

describe('HTTP semantics are enforced, not decorative', () => {
  it('refuses a GET that writes — a prefetch must not be able to fire it', () => {
    const raw = spec([
      endpoint({
        method: 'GET',
        steps: [{ op: 'records.put', as: 'w', collection: 'notes', data: { a: 1 } }]
      })
    ])
    expect(messages(raw)).toMatch(/cannot write records/)
  })

  it('allows the same steps under POST', () => {
    const raw = spec([
      endpoint({
        method: 'POST',
        auth: 'user',
        steps: [{ op: 'records.put', as: 'w', collection: 'notes', data: { a: 1 } }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(true)
  })
})

// ── names, shapes and the URL ────────────────────────────────────────────────

describe('names and URLs', () => {
  it('refuses names that are not URL-safe', () => {
    for (const name of ['Latest', 'la test', 'la/test', '-x', 'x-', '']) {
      expect(validateApiSpec(spec([endpoint({ name })])).ok).toBe(false)
    }
  })

  it('refuses duplicate endpoint names within one controller', () => {
    expect(messages(spec([endpoint({ name: 'a' }), endpoint({ name: 'a' })])))
      .toMatch(/duplicate endpoint/)
  })

  it('refuses duplicate controller names', () => {
    const raw = { version: 1, controllers: [
      { name: 'a', endpoints: [endpoint()] },
      { name: 'a', endpoints: [endpoint()] }
    ] }
    expect(messages(raw)).toMatch(/duplicate controller/)
  })

  it('builds the documented URL shape', () => {
    expect(endpointUrl('alice', 'btc-tracker', 'quotes', 'latest'))
      .toBe('/alice/api/widgets/btc-tracker/quotes/latest')
    expect(endpointUrl('alice', 'btc-tracker', 'quotes', 'latest', 'https://nexow.ai'))
      .toBe('https://nexow.ai/alice/api/widgets/btc-tracker/quotes/latest')
  })

  it('refuses a default the enum forbids, and a required param with a default', () => {
    expect(messages(spec([endpoint({
      params: [{ name: 'a', type: 'string', enum: ['x'], default: 'y' }]
    })]))).toMatch(/not one of the enum values/)
    expect(messages(spec([endpoint({
      params: [{ name: 'a', type: 'string', required: true, default: 'y' }]
    })]))).toMatch(/cannot also have a default/)
  })
})

// ── totality: it reports, it never throws ────────────────────────────────────

describe('validateApiSpec is total', () => {
  it.each([null, undefined, 7, 'spec', [], true])('survives %p', (raw) => {
    expect(() => validateApiSpec(raw)).not.toThrow()
    expect(validateApiSpec(raw).ok).toBe(false)
  })

  it('survives deeply nested junk in every value slot', () => {
    const deep: unknown = Array.from({ length: 40 }).reduce<unknown>((acc) => ({ a: acc }), 1)
    const raw = spec([endpoint({ steps: [{ op: 'transform', as: 'x', from: deep as never, pipeline: [] }] })])
    expect(() => validateApiSpec(raw)).not.toThrow()
    expect(validateApiSpec(raw).ok).toBe(false)
  })

  it('reports EVERY issue, not just the first', () => {
    const raw = spec([endpoint({ name: 'BAD', auth: 'nope' as never, steps: [] })])
    expect(validateApiSpec(raw).issues.length).toBeGreaterThan(2)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// SECURITY REGRESSIONS
//
// Each of these was a live hole in an earlier draft of this module, found by
// reading the code rather than by a failing test. They are written as the
// EXPLOIT, not as the rule, so that a future relaxation of the rule fails here
// with the attack spelled out rather than with "expected true to be false".
// ─────────────────────────────────────────────────────────────────────────────

describe('SECURITY: a venue step cannot be steered by the caller', () => {
  it('refuses anonymous arbitrary SQL against the author\'s database', () => {
    // curl '…/db/run?sql=SELECT * FROM customers' — public tier, author's key.
    const raw = spec([
      endpoint({
        name: 'run',
        auth: 'public',
        params: [{ name: 'sql', type: 'string', required: true }],
        steps: [{
          op: 'venue', as: 'rows', method: 'query', venue: 'clickhouse',
          params: { sql: { $ref: 'input.sql' } }
        }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(false)
    // `sql` is an OPAQUE param: it may not come from the request at all.
    expect(messages(raw)).toMatch(/must be a fixed value/)
  })

  it('refuses an arbitrary REST path against the author\'s broker', () => {
    // ?path=/v3/accounts/<id>/transactions — venueGet's `path` is a SCALAR, so
    // the refusal here is the missing enum rather than opacity.
    const raw = spec([
      endpoint({
        name: 'proxy',
        auth: 'public',
        params: [{ name: 'path', type: 'string', required: true }],
        steps: [{
          op: 'venue', as: 'out', method: 'venueGet', venue: 'oanda',
          params: { path: { $ref: 'input.path' } }
        }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(false)
    expect(messages(raw)).toMatch(/must list the values it accepts/)
  })

  it('ALLOWS the same path when the author enumerates what they publish', () => {
    const raw = spec([
      endpoint({
        name: 'proxy',
        auth: 'public',
        params: [{ name: 'path', type: 'string', required: true, enum: ['/v3/instruments'] }],
        steps: [{
          op: 'venue', as: 'out', method: 'venueGet', venue: 'oanda',
          params: { path: { $ref: 'input.path' } }
        }]
      })
    ])
    expect(messages(raw)).toBe('')
    expect(validateApiSpec(raw).ok).toBe(true)
  })

  it('refuses laundering an unenumerated value through an earlier step', () => {
    const raw = spec([
      endpoint({
        name: 'launder',
        auth: 'public',
        params: [{ name: 'sym', type: 'string', required: true }],
        steps: [
          { op: 'transform', as: 'mid', from: { s: { $ref: 'input.sym' } }, pipeline: [] },
          {
            op: 'venue', as: 'out', method: 'history', venue: 'oanda',
            params: { symbol: { $ref: 'steps.mid.s' } }
          }
        ]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(false)
    expect(messages(raw)).toMatch(/may only come from a declared parameter/)
  })

  it('refuses a param the venue method does not declare', () => {
    const raw = spec([
      endpoint({
        steps: [{
          op: 'venue', as: 'out', method: 'history', venue: 'oanda',
          params: { accountId: 'someone-elses' }
        }]
      })
    ])
    expect(messages(raw)).toMatch(/is not a parameter of history/)
  })

  it('always allows a literal — it is the author\'s own constant', () => {
    const raw = spec([
      endpoint({
        steps: [{
          op: 'venue', as: 'rows', method: 'query', venue: 'clickhouse',
          params: { sql: 'SELECT 1' }
        }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(true)
  })
})

describe('SECURITY: an http step cannot become an open proxy', () => {
  it('refuses a url taken from the request', () => {
    // ?url=https://victim.example/admin on Nexow's egress IP.
    const raw = spec([
      endpoint({
        params: [{ name: 'target', type: 'string' }],
        steps: [{ op: 'http', as: 'out', url: { $ref: 'input.target' } as never }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(false)
    expect(messages(raw)).toMatch(/must be a fixed https address/)
  })

  it('refuses a non-https literal', () => {
    for (const url of ['http://x.example', 'file:///etc/passwd', 'not a url', '']) {
      const raw = spec([endpoint({ steps: [{ op: 'http', as: 'o', url }] })])
      expect(validateApiSpec(raw).ok).toBe(false)
    }
  })

  it('allows a fixed host with caller-supplied QUERY values', () => {
    // The author fixes where it goes; the caller only parameterizes it.
    const raw = spec([
      endpoint({
        params: [{ name: 'city', type: 'string' }],
        steps: [{
          op: 'http', as: 'out',
          url: 'https://api.open-meteo.com/v1/forecast',
          query: { city: { $ref: 'input.city' } }
        }]
      })
    ])
    expect(messages(raw)).toBe('')
    expect(validateApiSpec(raw).ok).toBe(true)
  })
})

describe('SECURITY: a per-caller answer cannot be cached', () => {
  it('detects `mine` and a caller ref as caller-dependent', () => {
    expect(isCallerDependent([{ op: 'records.query', as: 'r', collection: 'n', mine: true }])).toBe(true)
    expect(isCallerDependent([
      { op: 'transform', as: 't', from: { who: { $ref: 'caller.id' } }, pipeline: [] }
    ])).toBe(true)
    expect(isCallerDependent([
      { op: 'transform', as: 't', from: { a: 1 }, pipeline: [] }
    ])).toBe(false)
  })

  it('refuses to publish a cached endpoint that reads the caller\'s own rows', () => {
    // Alice's rows land under the empty param key; Bob passes the same tier gate
    // and is served them within the ttl.
    const raw = spec([
      endpoint({
        auth: 'user',
        ttlSeconds: 300,
        steps: [{ op: 'records.query', as: 'rows', collection: 'submissions', mine: true }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(false)
    expect(messages(raw)).toMatch(/cannot be cached/)
  })

  it('allows the same endpoint uncached', () => {
    const raw = spec([
      endpoint({
        auth: 'user',
        ttlSeconds: 0,
        steps: [{ op: 'records.query', as: 'rows', collection: 'submissions', mine: true }]
      })
    ])
    expect(validateApiSpec(raw).ok).toBe(true)
  })
})
