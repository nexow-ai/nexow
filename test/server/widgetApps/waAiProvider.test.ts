// @vitest-environment node
//
// `ctx.ai.chat({ provider })` — a widget backend spending the DEPLOYER's own model
// key (Connections → AI) instead of credits. What has to hold: the provider must be
// declared in permissions.ai.providers, the deployer's default key for it is the one
// used, the call goes to that provider's fixed host in the OpenAI chat shape, no
// credit gate opens (and no Claude-priced Usage row is written), and the provider's
// own refusal reaches the backend as `upstream`.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYER, deploymentRow, installSigningKey, makeWaEvent, manifest, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

const gate = vi.hoisted(() => ({ opens: 0 }))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(chars / 4),
  openCreditGateForUser: vi.fn(async () => {
    gate.opens++
    throw new Error('the credit gate must not open for a provider call')
  })
}))

const vault = vi.hoisted(() => ({
  conns: [] as Record<string, unknown>[],
  opened: [] as string[],
  keys: {} as Record<string, string>,
  missing: false
}))
vi.mock('~~/server/utils/copilotUserData', () => ({
  listConnections: vi.fn(async () => vault.conns),
  openUserConnection: vi.fn(async (_db: unknown, _user: string, conn: { id: string; venueId: string; label: string }) => {
    vault.opened.push(conn.id)
    if (vault.missing) throw new Error(`The credentials for "${conn.label}" are not in the account vault (privacy mode, or never saved) — background runs cannot use it.`)
    return { providerId: conn.venueId, environment: null, accountId: null, credentials: { apiKey: vault.keys[conn.id] ?? '' } }
  })
}))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const chatRoute = (await import('~~/server/routes/_wa/ai/chat.post')).default as unknown as (e: unknown) => Promise<any>

const fetchMock = vi.fn()

async function chat(req: unknown) {
  body = { req }
  const { event, res } = makeWaEvent(await mintToken({ t: 'job', c: null, r: 'owner' }))
  return { envelope: await chatRoute(event), status: res.statusCode }
}

function completion(text: string) {
  return new Response(JSON.stringify({
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 30, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 10 } }
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

function withProviders(providers: string[] | undefined) {
  const base = manifest()
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow({
    manifest: manifest({ permissions: { ...base.permissions, ai: { maxRounds: 3, ...(providers ? { providers } : {}) } } })
  }))
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_signals', 'user_docs'])
  fake.db.rpc.widget_app_usage_bump = () => null
  installSigningKey()
  gate.opens = 0
  vault.conns = [
    { id: 'oa-new', venueId: 'openai', label: 'Work', connectedAt: 200, hasCredentials: true },
    { id: 'oa-old', venueId: 'openai', label: 'Personal', connectedAt: 100, hasCredentials: true },
    { id: 'ds-1', venueId: 'deepseek', label: 'DeepSeek', connectedAt: 50, hasCredentials: true }
  ]
  vault.keys = { 'oa-new': 'sk-work', 'oa-old': 'sk-personal', 'ds-1': 'sk-ds' }
  vault.opened = []
  vault.missing = false
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('_wa/ai/chat with a provider', () => {
  it("calls the provider's fixed host with the deployer's default key, no credit gate", async () => {
    withProviders(['openai'])
    fetchMock.mockResolvedValue(completion('hola'))
    const r = await chat({ provider: 'openai', model: 'gpt-4.1-mini', system: 'be brief', messages: [{ role: 'user', content: 'hi' }], maxTokens: 9999 })

    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result).toEqual({
      text: 'hola',
      stopReason: 'end_turn',
      model: 'gpt-4.1-mini',
      provider: 'openai',
      usage: { inputTokens: 20, outputTokens: 7, cacheReadTokens: 10, cacheWriteTokens: 0 }
    })
    // The OLDEST OpenAI connection is the default, as in the Connections panel.
    expect(vault.opened).toEqual(['oa-old'])
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.openai.com/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-personal')
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-4.1-mini',
      messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }],
      max_completion_tokens: 4096,
      stream: false
    })
    expect(gate.opens).toBe(0)
    // Metered against the app; no Claude-priced Account → Usage row.
    expect(fake.db.rpcCalls.find((c) => c.fn === 'widget_app_usage_bump')?.args).toMatchObject({ p_ai_tokens: 37 })
    expect(rowsIn(fake.db, 'user_docs')).toHaveLength(0)
  })

  it('uses max_tokens for the non-OpenAI providers', async () => {
    withProviders(['deepseek'])
    fetchMock.mockResolvedValue(completion('ok'))
    await chat({ provider: 'deepseek', model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.deepseek.com/chat/completions')
    expect(JSON.parse(String(init.body))).toMatchObject({ max_tokens: 1024 })
  })

  it('refuses a provider the app never declared, before touching the vault', async () => {
    withProviders(['deepseek'])
    const r = await chat({ provider: 'openai', model: 'gpt-4.1-mini', messages: [{ role: 'user', content: 'hi' }] })
    expect(r.envelope).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(vault.opened).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a provider that is not an AI provider, and a call with no model', async () => {
    withProviders(['openai'])
    expect((await chat({ provider: 'binance', messages: [{ role: 'user', content: 'hi' }] })).envelope).toMatchObject({ ok: false, error: { code: 'badRequest' } })
    expect((await chat({ provider: 'openai', messages: [{ role: 'user', content: 'hi' }] })).envelope).toMatchObject({ ok: false, error: { code: 'badRequest' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses non-text content blocks rather than mangling them', async () => {
    withProviders(['openai'])
    const r = await chat({
      provider: 'openai',
      model: 'gpt-4.1-mini',
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'x' } }] }]
    })
    expect(r.envelope).toMatchObject({ ok: false, error: { code: 'badRequest' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('says so when the deployer has no key for the provider, or keeps it browser-only', async () => {
    withProviders(['gemini', 'openai'])
    const none = await chat({ provider: 'gemini', model: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] })
    expect(none.envelope).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(String(none.envelope.error.message)).toMatch(/no Gemini key/)

    vault.missing = true
    const privacy = await chat({ provider: 'openai', model: 'gpt-4.1-mini', messages: [{ role: 'user', content: 'hi' }] })
    expect(privacy.envelope).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(String(privacy.envelope.error.message)).toMatch(/privacy mode/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("hands the provider's own refusal to the backend as upstream", async () => {
    withProviders(['openai'])
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'You exceeded your current quota' } }), { status: 429 }))
    const r = await chat({ provider: 'openai', model: 'gpt-4.1-mini', messages: [{ role: 'user', content: 'hi' }] })
    expect(r.envelope).toMatchObject({ ok: false, error: { code: 'upstream' } })
    expect(String(r.envelope.error.message)).toBe('OpenAI: You exceeded your current quota')
  })
})
