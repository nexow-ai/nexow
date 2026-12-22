// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  MAX_API_ROUTES,
  MAX_JOBS,
  MAX_SECRETS,
  MAX_MANIFEST_BYTES,
  formatManifestIssues,
  lintManifestAgainstExports,
  parseManifest,
  scheduleToMs,
  validateBackendFiles,
  validateManifest,
  agentJobName,
  agentOfJob,
  type AppManifest
} from '~/widgets/apps/manifest'
import { BACKEND_ENTRY } from '~/widgets/files'

const base = (): Record<string, unknown> => ({ version: 1, slug: 'btc-desk', name: 'BTC Desk' })

function issuesAt(raw: unknown): string[] {
  const r = validateManifest(raw)
  return r.ok ? [] : r.issues.map((i) => i.at)
}

describe('validateManifest', () => {
  it('accepts the minimal manifest and the full example', () => {
    expect(validateManifest(base()).ok).toBe(true)
    const full = {
      ...base(),
      api: { quotes: { method: 'GET', auth: 'public', ttlSeconds: 15 }, order: { method: 'POST', auth: 'member' } },
      jobs: { poll: { schedule: '5m', timeoutMs: 30000 } },
      events: ['member.joined', 'payment.verified', 'bot:1234-abcd'],
      tools: { lookup: { description: 'Look a symbol up', input: { symbol: 'string' } } },
      collections: { orders: { read: 'members', schema: { symbol: 'string', qty: 'number' } } },
      membership: { join: 'open' },
      channels: { ticks: { subscribe: 'members', publish: 'backend' } },
      permissions: {
        egress: ['api.exchange.com'],
        connections: ['conn-1'],
        ai: { models: ['claude-sonnet-5-5'], webSearch: false, maxRounds: 8 },
        notify: true,
        wallet: { receive: '7EqQdEULxWcraVx3mXKFjc84LhCkMGZCkRuDpvcMwJeK' }
      },
      secrets: ['EXCHANGE_KEY'],
      legacy: { kind: 'bot', id: 'b1', processor: 'threshold' }
    }
    const r = validateManifest(full)
    expect(r.ok, formatManifestIssues(r.issues)).toBe(true)
    if (r.ok) expect(r.manifest.jobs?.poll?.schedule).toBe('5m')
  })

  it('refuses unknown keys, bad slugs and the wrong version', () => {
    expect(issuesAt({ ...base(), permisions: {} })).toContain('permisions')
    expect(issuesAt({ ...base(), slug: 'Bad Slug' })).toContain('slug')
    expect(issuesAt({ ...base(), version: 2 })).toContain('version')
    expect(validateManifest(null).ok).toBe(false)
    expect(validateManifest([]).ok).toBe(false)
  })

  it('only caches a public GET', () => {
    // A cached answer is handed to the NEXT caller, whoever they are — the widget-API
    // leak (rule 3) in manifest form.
    expect(issuesAt({ ...base(), api: { me: { method: 'GET', auth: 'user', ttlSeconds: 10 } } })).toContain('api.me.ttlSeconds')
    expect(issuesAt({ ...base(), api: { add: { method: 'POST', auth: 'public', ttlSeconds: 10 } } })).toContain('api.add.ttlSeconds')
    expect(issuesAt({ ...base(), api: { q: { method: 'GET', auth: 'public', ttlSeconds: 10 } } })).toEqual([])
  })

  it('bounds every block', () => {
    const api = Object.fromEntries(Array.from({ length: MAX_API_ROUTES + 1 }, (_, i) => [`r${i}`, { method: 'GET', auth: 'public' }]))
    expect(issuesAt({ ...base(), api })).toContain('api')
    const jobs = Object.fromEntries(Array.from({ length: MAX_JOBS + 1 }, (_, i) => [`j${i}`, { schedule: '1h' }]))
    expect(issuesAt({ ...base(), jobs })).toContain('jobs')
    const secrets = Array.from({ length: MAX_SECRETS + 1 }, (_, i) => `S${i}`)
    expect(issuesAt({ ...base(), secrets })).toContain('secrets')
  })

  it('validates job schedules and timeouts', () => {
    expect(issuesAt({ ...base(), jobs: { a: { schedule: 'every 5 minutes' } } })).toContain('jobs.a.schedule')
    expect(issuesAt({ ...base(), jobs: { a: { schedule: '0m' } } })).toContain('jobs.a.schedule')
    expect(issuesAt({ ...base(), jobs: { a: { schedule: '5m', timeoutMs: 999 } } })).toContain('jobs.a.timeoutMs')
    expect(issuesAt({ ...base(), jobs: { a: { schedule: '5m', timeoutMs: 120000 } } })).toContain('jobs.a.timeoutMs')
    expect(issuesAt({ ...base(), jobs: { 'Bad Name': { schedule: '5m' } } })).toContain('jobs.Bad Name')
  })

  it('refuses egress hosts that are not plain hostnames', () => {
    // IP literals, wildcards, schemes and ports would widen the egress allow-list past
    // what the outbound Worker can reason about per host.
    for (const bad of ['10.0.0.1', '*.example.com', 'https://api.x.com', 'api.x.com:8443', 'localhost', 'EXAMPLE.com']) {
      expect(issuesAt({ ...base(), permissions: { egress: [bad] } }), bad).toContain('permissions.egress.0')
    }
    expect(issuesAt({ ...base(), permissions: { egress: ['api.open-meteo.com', 'a.b.c.example.io'] } })).toEqual([])
  })

  it('refuses secret names that would shadow the prelude bindings', () => {
    for (const bad of ['WA_TOKEN', 'NEXOW', 'NEXOW_KEY', 'lower', '1ABC']) {
      expect(issuesAt({ ...base(), secrets: [bad] }), bad).toContain('secrets.0')
    }
    expect(issuesAt({ ...base(), secrets: ['API_KEY', 'A'] })).toEqual([])
    expect(issuesAt({ ...base(), secrets: ['API_KEY', 'API_KEY'] })).toContain('secrets.1')
  })

  it('reserves the underscore collection prefix for the host', () => {
    expect(issuesAt({ ...base(), collections: { _state: { read: 'backend' } } })).toContain('collections._state')
  })

  it('wallet.receive must be a Solana address', () => {
    expect(issuesAt({ ...base(), permissions: { wallet: { receive: '0xabc' } } })).toContain('permissions.wallet')
  })

  it('needs permissions.ai for tools and a connection for unattended trading', () => {
    expect(issuesAt({ ...base(), tools: { t: { description: 'x' } } })).toContain('tools')
    expect(issuesAt({ ...base(), tools: { t: { description: 'x' } }, permissions: { ai: {} } })).toEqual([])
    expect(issuesAt({ ...base(), permissions: { trading: { unattended: true } } })).toContain('permissions.trading')
    expect(issuesAt({ ...base(), permissions: { trading: { unattended: true }, connections: ['c'] } })).toEqual([])
  })

  it("accepts only AI-tab providers in permissions.ai.providers — the deployer's own keys", () => {
    // anthropic serves agents (`anthropic:<model>`); the rest also serve ctx.ai.chat.
    expect(issuesAt({ ...base(), permissions: { ai: { providers: ['openai', 'openrouter', 'gemini', 'anthropic'] } } })).toEqual([])
    expect(issuesAt({ ...base(), permissions: { ai: { providers: ['claude'] } } })).toContain('permissions.ai.providers.0')
    expect(issuesAt({ ...base(), permissions: { ai: { providers: ['higgsfield'] } } })).toContain('permissions.ai.providers.0')
    expect(issuesAt({ ...base(), permissions: { ai: { providers: ['openai', 'openai'] } } })).toContain('permissions.ai.providers.1')
    expect(issuesAt({ ...base(), permissions: { ai: { providers: 'openai' } } })).toContain('permissions.ai.providers')
  })

  it('reports every issue, not the first', () => {
    const r = validateManifest({ version: 2, slug: '!', name: '' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.issues.map((i) => i.at).sort()).toEqual(['name', 'slug', 'version'])
  })
})

describe('validateManifest — agents', () => {
  const withAgents = (agents: unknown, permissions: Record<string, unknown> = {}) => ({
    ...base(),
    permissions: { connections: ['conn-1'], ai: { maxRounds: 8 }, trading: { unattended: true }, ...permissions },
    agents
  })

  it('accepts a team: analysts consulted by a trading decider on a schedule', () => {
    const r = validateManifest(withAgents({
      analyst: { name: 'Analyst', instructions: 'Read the market.', tools: ['market'] },
      trader: { instructions: 'Decide.', tools: ['market', 'account', 'trading'], consults: ['analyst'], schedule: '15m', connections: { broker: 'conn-1' }, memory: true, maxRounds: 6 }
    }))
    expect(r.ok, JSON.stringify(r.issues)).toBe(true)
  })

  it('refuses agents without AI, unknown tools, an undeclared or missing broker, a self/ghost consult', () => {
    expect(issuesAt({ ...base(), agents: { a: { instructions: 'x' } } })).toContain('agents')
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['teleport'] } }))).toContain('agents.a.tools.0')
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['trading'] } }))).toContain('agents.a.connections.broker')
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['market'], connections: { broker: 'nope' } } }))).toContain('agents.a.connections.broker')
    expect(issuesAt(withAgents({ a: { instructions: 'x', consults: ['a', 'ghost'] } }))).toEqual(expect.arrayContaining(['agents.a.consults.0', 'agents.a.consults.1']))
    expect(issuesAt(withAgents({ a: { instructions: '' } }))).toContain('agents.a.instructions')
  })

  it('the github tools need a declared connection of their own', () => {
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['github'] } }))).toContain('agents.a.connections.github')
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['github'], connections: { github: 'nope' } } }))).toContain('agents.a.connections.github')
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['github'], connections: { github: 'conn-1' } } }))).toEqual([])
  })

  it('the trading tools need the author’s unattended opt-in', () => {
    expect(issuesAt(withAgents({ a: { instructions: 'x', tools: ['trading'], connections: { broker: 'conn-1' } } }, { trading: { unattended: false } })))
      .toContain('agents.a.tools')
  })
})

describe('agent jobs', () => {
  it('round-trips a key through its job name, which a declared job name can never take', () => {
    expect(agentOfJob(agentJobName('trader'))).toBe('trader')
    expect(agentOfJob('poll')).toBeNull()
    expect(issuesAt({ ...base(), jobs: { [agentJobName('x')]: { schedule: '5m' } } })).toContain(`jobs.${agentJobName('x')}`)
  })
})

describe('parseManifest', () => {
  it('rejects malformed JSON and oversized text with a message', () => {
    const bad = parseManifest('{ not json')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.issues[0]!.message).toMatch(/not valid JSON/)
    const big = parseManifest(JSON.stringify({ ...base(), name: 'x'.repeat(MAX_MANIFEST_BYTES) }))
    expect(big.ok).toBe(false)
  })

  it('round-trips a valid document', () => {
    const r = parseManifest(JSON.stringify(base()))
    expect(r.ok).toBe(true)
  })
})

describe('scheduleToMs', () => {
  it('parses the interval grammar and nothing else', () => {
    expect(scheduleToMs('5m')).toBe(300_000)
    expect(scheduleToMs('1h')).toBe(3_600_000)
    expect(scheduleToMs('2d')).toBe(2 * 86_400_000)
    expect(scheduleToMs(' 15m ')).toBe(900_000)
    for (const bad of ['', '0m', 'm', '5s', '*/5 * * * *', '5 minutes']) expect(scheduleToMs(bad), bad).toBeNull()
    expect(scheduleToMs(undefined as unknown as string)).toBeNull()
  })
})

describe('lintManifestAgainstExports', () => {
  it('names each declared handler the backend does not export', () => {
    const m = validateManifest({
      ...base(),
      api: { quotes: { method: 'GET', auth: 'public' } },
      jobs: { poll: { schedule: '5m' } },
      events: ['install'],
      tools: { t: { description: 'x' } },
      permissions: { ai: {} }
    })
    expect(m.ok).toBe(true)
    const issues = lintManifestAgainstExports((m as { manifest: AppManifest }).manifest, { api: ['quotes'], jobs: [], events: ['install'], tools: [] })
    expect(issues).toHaveLength(2)
    expect(issues[0]).toMatch(/job 'poll'/)
    expect(issues[1]).toMatch(/tool 't'/)
  })
})

describe('validateBackendFiles', () => {
  it('needs the entry, only .js under backend/, and bounded size', () => {
    expect(validateBackendFiles([{ path: 'index.js', code: '' }])).toMatch(/backend\/index\.js/)
    expect(validateBackendFiles([{ path: BACKEND_ENTRY, code: '' }, { path: 'backend/data.json', code: '{}' }])).toMatch(/only \.js/)
    expect(validateBackendFiles([{ path: BACKEND_ENTRY, code: 'x'.repeat(150_001) }])).toMatch(/too large/)
    expect(validateBackendFiles([{ path: BACKEND_ENTRY, code: 'export default {}' }, { path: 'backend/lib/a.js', code: '' }])).toBeNull()
  })
})
