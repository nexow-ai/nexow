// @vitest-environment node
//
// The Nexow MCP connector: server/routes/mcp.ts, server/utils/mcp/*, the RFC 9728
// metadata routes, and the rule that a connected app's token works at /mcp only.
//
// The database is an in-memory fake that understands the handful of PostgREST
// calls the tools make, scoped per user the way RLS would scope it — so the tests
// exercise the real tool code, not stubs of it.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

const { SUPABASE_URL } = vi.hoisted(() => ({ SUPABASE_URL: 'https://ref.supabase.co' }))
const ISSUER = `${SUPABASE_URL}/auth/v1`

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  claimsByToken: {} as Record<string, Record<string, unknown> | null>,
  inserted: [] as { table: string, row: Row, as: string }[],
  rate: { allowed: true, remaining: 10, retryAfter: '0' } as { allowed: boolean, remaining: number, retryAfter: string },
  factors: [] as { status: string }[],
  queue: vi.fn(),
  addWidget: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  persist: vi.fn(),
  deploy: vi.fn(),
  engine: 'wfp' as string
}))

/** A tiny PostgREST look-alike: eq filters, order/limit, maybeSingle/single, insert,
 *  and `alias:data->key` projections. `as` names the client, for RLS-style scoping. */
function fakeDb(as: string, uid: string | null) {
  return {
    from(table: string) {
      const filters: [string, unknown][] = []
      let projection = ''
      let limit = Infinity
      let pendingInsert: Row | null = null
      const rows = () => (state.tables[table] ?? [])
        .filter((r) => {
          // RLS, roughly: an owned row is visible to its owner only; the service role sees all.
          const owner = r.user_id ?? r.profile_id ?? (table === 'profiles' ? r.id : undefined)
          return uid === null || owner === undefined || owner === uid
        })
        .filter(r => filters.every(([k, v]) => r[k] === v))
        .slice(0, limit)
        .map((r) => {
          const out: Row = { ...r }
          for (const token of projection.split(',').map(s => s.trim())) {
            const m = /^(\w+):data->(\w+)$/.exec(token)
            if (m) out[m[1]!] = (r.data as Row | undefined)?.[m[2]!] ?? null
          }
          return out
        })
      const result = (single: boolean) => {
        if (pendingInsert) {
          const row = { id: `row-${state.inserted.length + 1}`, created_at: '2026-11-06T00:00:00Z', ...pendingInsert }
          state.inserted.push({ table, row, as })
          ;(state.tables[table] ??= []).push(row)
          return { data: row, error: null }
        }
        const r = rows()
        return { data: single ? (r[0] ?? null) : r, error: null }
      }
      const q: Record<string, unknown> = {
        select(cols = '') { projection = cols; return q },
        eq(k: string, v: unknown) { filters.push([k, v]); return q },
        order() { return q },
        limit(n: number) { limit = n; return q },
        insert(row: Row) { pendingInsert = row; return q },
        upsert(row: Row | Row[]) {
          for (const r of Array.isArray(row) ? row : [row]) state.inserted.push({ table, row: r, as })
          return Promise.resolve({ error: null })
        },
        maybeSingle: async () => result(true),
        single: async () => result(true),
        then(resolve: (v: unknown) => void) { resolve(result(false)) }
      }
      return q
    }
  }
}

vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => ({ public: { supabase: { url: SUPABASE_URL, key: 'anon-key' }, appVersion: '9.9.9' } })
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, opts?: { global?: { headers?: { Authorization?: string } } }) => {
    const token = opts?.global?.headers?.Authorization?.replace(/^Bearer /, '') ?? null
    const claims = token ? state.claimsByToken[token] : null
    return {
      ...fakeDb(token ? `user:${token}` : 'anon', token ? String(claims?.sub ?? 'nobody') : 'nobody'),
      auth: {
        getClaims: async (t: string) => {
          if (t === 'tok-garbage') throw new Error('Invalid UTF-8 sequence')
          const c = state.claimsByToken[t]
          return c ? { data: { claims: c }, error: null } : { data: null, error: new Error('invalid JWT') }
        },
        getUser: async (t: string) => ({ data: { user: state.claimsByToken[t] ? { id: state.claimsByToken[t]!.sub } : null }, error: null })
      }
    }
  }
}))
vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    ...fakeDb('service', null),
    auth: { admin: { mfa: { listFactors: async () => ({ data: { factors: state.factors }, error: null }) } } }
  })
}))
vi.mock('~~/server/utils/sharedRateLimit', async original => ({
  ...await original<typeof import('~~/server/utils/sharedRateLimit')>(),
  hitSharedRateLimit: async () => state.rate
}))
vi.mock('~~/server/utils/widgetBuildJobs', () => ({ persistBuildResult: state.persist }))
vi.mock('~~/server/utils/mcp/examples', async original => ({
  ...await original<typeof import('~~/server/utils/mcp/examples')>(),
  loadWidgetExample: async (slug: string) => (slug === 'water' ? '// nexow:mobile-ready\nexport async function render(ctx) {}' : null)
}))
vi.mock('~~/server/utils/widgetApps/deployService', () => ({ deployWidgetApp: state.deploy }))
vi.mock('~~/server/utils/widgetApps/engine', async original => ({
  ...await original<typeof import('~~/server/utils/widgetApps/engine')>(),
  chooseEngine: () => state.engine
}))
vi.mock('~~/server/utils/copilotWidgetBuild', () => ({
  addWidgetToScreen: state.addWidget,
  queueServerWidgetTurn: state.queue,
  renameWidgetOnScreen: state.rename,
  removeWidgetFromScreen: state.remove
}))

let handler: (event: H3Event) => Promise<unknown>
let metadataHandler: (event: H3Event) => unknown
let auth: typeof import('~~/server/utils/mcp/auth')
let protocol: typeof import('~~/server/utils/mcp/protocol')
let embed: typeof import('~~/server/utils/widgetEmbed')

beforeAll(async () => {
  handler = (await import('~~/server/routes/mcp')).default as never
  metadataHandler = (await import('~~/server/routes/.well-known/oauth-protected-resource/mcp.get')).default as never
  auth = await import('~~/server/utils/mcp/auth')
  protocol = await import('~~/server/utils/mcp/protocol')
  embed = await import('~~/server/utils/widgetEmbed')
})

const USER = 'user-a'
const OTHER = 'user-b'
const claims = (over: Record<string, unknown> = {}) => ({
  sub: USER, iss: ISSUER, aud: 'authenticated', role: 'authenticated', client_id: 'claude-client', email: 'a@example.com', aal: 'aal1', ...over
})

beforeEach(() => {
  state.inserted = []
  state.rate = { allowed: true, remaining: 10, retryAfter: '0' }
  state.factors = []
  state.queue.mockReset().mockResolvedValue({ jobId: 'job-1', turnId: 'turn-1' })
  state.addWidget.mockReset().mockResolvedValue({ widget: { id: 'new-widget', title: 'BTC price' } })
  state.rename.mockReset().mockResolvedValue(undefined)
  state.remove.mockReset().mockResolvedValue(undefined)
  state.persist.mockReset().mockResolvedValue({ versionId: 'v-new' })
  state.engine = 'wfp'
  state.deploy.mockReset().mockResolvedValue({ ok: true, deployment: { status: 'active', slug: 'clock', manifest: { name: 'Clock' } } })
  state.claimsByToken = {
    'tok-a': claims(),
    'tok-session': claims({ client_id: undefined }),
    'tok-foreign': claims({ iss: 'https://evil.example/auth/v1' }),
    'tok-anon': claims({ role: 'anon', aud: 'anon' })
  }
  state.tables = {
    profiles: [{ id: USER, username: 'alice', display_name: 'Alice' }, { id: OTHER, username: 'bob', display_name: 'Bob' }],
    workspace_layouts: [
      { user_id: USER, rev: 3, layout: { workspaces: [{ id: 'ws-1', name: 'Trading', dashboards: [{ id: 'd-1', name: 'Main', widgets: [{ id: 'w-1', title: 'Prices', fx: 0, fy: 0, fw: 1, fh: 1 }] }] }] } },
      { user_id: OTHER, rev: 1, layout: { workspaces: [{ id: 'ws-b', name: 'Secret', dashboards: [{ id: 'd-b', name: 'Bob', widgets: [{ id: 'w-b', title: 'Bob widget', fx: 0, fy: 0, fw: 1, fh: 1 }] }] }] } }
    ],
    user_docs: [
      { user_id: USER, collection: 'widget', doc_id: 'w-1', deleted: false, data: { activeVersionId: 'v-1', icon: null } },
      { user_id: USER, collection: 'state', doc_id: 'w-1', deleted: false, data: { state: { symbols: ['BTC'] } } },
      { user_id: USER, collection: 'settings', doc_id: 'nexow-active-workspace', deleted: false, data: { v: 'ws-1' } },
      { user_id: OTHER, collection: 'state', doc_id: 'w-b', deleted: false, data: { state: { secret: true } } }
    ],
    credit_accounts: [{ user_id: USER, balance: 1000, held: 0, plan_key: 'free' }, { user_id: OTHER, balance: 5, held: 0, plan_key: 'pro' }],
    widget_build_jobs: [{ id: 'job-b', user_id: OTHER, widget_id: 'w-b', status: 'running' }],
    profile_posts: []
  }
})

function event(opts: { method?: string, body?: unknown, token?: string | null, url?: string } = {}) {
  const req = new IncomingMessage(new Socket())
  req.method = opts.method ?? 'POST'
  req.url = opts.url ?? '/mcp'
  const raw = opts.body === undefined ? '' : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)
  req.headers.host = 'x.nexow.ai'
  req.headers['x-forwarded-proto'] = 'https'
  req.headers['content-type'] = 'application/json'
  req.headers['content-length'] = String(Buffer.byteLength(raw))
  if (opts.token !== null) req.headers.authorization = `Bearer ${opts.token ?? 'tok-a'}`
  req.push(raw)
  req.push(null)
  return createEvent(req, new ServerResponse(req))
}

async function rpc(method: string, params?: Record<string, unknown>, token?: string) {
  const ev = event({ body: { jsonrpc: '2.0', id: 1, method, params }, token })
  const res = await handler(ev) as { result?: Record<string, unknown>, error?: { code: number, message: string } }
  return { ev, res }
}

async function call(name: string, args: Record<string, unknown> = {}, token?: string) {
  const { res } = await rpc('tools/call', { name, arguments: args }, token)
  const result = res.result as { content: { text: string }[], isError?: boolean, structuredContent?: Record<string, unknown> }
  return { ...result, text: result.content[0]!.text, data: result.structuredContent }
}

describe('discovery and the 401 that starts the OAuth flow', () => {
  it('publishes RFC 9728 metadata naming Supabase as the authorization server', () => {
    const ev = event({ method: 'GET', url: '/.well-known/oauth-protected-resource/mcp', token: null })
    expect(metadataHandler(ev)).toMatchObject({
      resource: 'https://x.nexow.ai/mcp',
      authorization_servers: [ISSUER],
      scopes_supported: ['openid', 'email', 'profile'],
      bearer_methods_supported: ['header']
    })
    expect(ev.node.res.getHeader('access-control-allow-origin')).toBe('*')
  })

  it('answers a request without a token with 401 and a resource_metadata pointer', async () => {
    const ev = event({ body: { jsonrpc: '2.0', id: 1, method: 'initialize' }, token: null })
    await expect(handler(ev)).rejects.toMatchObject({ statusCode: 401 })
    const header = String(ev.node.res.getHeader('www-authenticate'))
    expect(header).toContain('resource_metadata="https://x.nexow.ai/.well-known/oauth-protected-resource/mcp"')
    expect(header).not.toContain('error=')
  })

  it.each([
    ['an invalid or expired token', 'tok-bogus'],
    ['a token that does not even decode', 'tok-garbage'],
    ['an app session token (no client_id)', 'tok-session'],
    ['a token from another issuer', 'tok-foreign'],
    ['an anon token', 'tok-anon']
  ])('rejects %s with invalid_token', async (_label, token) => {
    const ev = event({ body: { jsonrpc: '2.0', id: 1, method: 'initialize' }, token })
    await expect(handler(ev)).rejects.toMatchObject({ statusCode: 401 })
    expect(String(ev.node.res.getHeader('www-authenticate'))).toContain('error="invalid_token"')
  })

  it('offers no GET stream and no sessions', async () => {
    const ev = event({ method: 'GET' })
    await expect(handler(ev)).rejects.toMatchObject({ statusCode: 405 })
    expect(ev.node.res.getHeader('allow')).toBe('POST, OPTIONS')
  })
})

describe('the JSON-RPC surface', () => {
  it('negotiates the protocol version and names the server', async () => {
    const { res } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude' } })
    expect(res.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'nexow', version: '9.9.9' }, capabilities: { tools: {} } })
    expect(protocol.negotiateProtocolVersion('1999-01-01')).toBe(protocol.LATEST_PROTOCOL_VERSION)
  })

  it('accepts notifications with 202 and no body', async () => {
    const ev = event({ body: { jsonrpc: '2.0', method: 'notifications/initialized' } })
    expect(await handler(ev)).toBe('')
    expect(ev.node.res.statusCode).toBe(202)
  })

  it('reports parse errors, batches and unknown methods as JSON-RPC errors', async () => {
    const bad = event({ body: '{nope' })
    expect(await handler(bad)).toMatchObject({ error: { code: protocol.JSONRPC.parseError } })
    const batch = event({ body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }] })
    expect(await handler(batch)).toMatchObject({ error: { code: protocol.JSONRPC.invalidRequest } })
    expect((await rpc('resources/list')).res).toMatchObject({ error: { code: protocol.JSONRPC.methodNotFound } })
    expect((await rpc('tools/call', { name: 'drop_tables' })).res).toMatchObject({ error: { code: protocol.JSONRPC.invalidParams } })
  })

  it('lists every tool with a schema and honest annotations', async () => {
    const { res } = await rpc('tools/list')
    const tools = (res.result as { tools: { name: string, inputSchema: { type: string }, annotations: Record<string, boolean> }[] }).tools
    expect(tools.map(t => t.name)).toEqual([
      'whoami', 'list_workspaces', 'list_dashboards', 'list_widgets', 'get_widget', 'get_widget_state', 'list_my_posts',
      'get_credit_balance', 'get_widget_authoring_guide', 'get_widget_example', 'create_widget_from_code', 'create_widget_from_html', 'update_widget_code',
      'create_widget_from_prompt', 'get_build_job', 'rename_widget', 'update_widget_state', 'publish_post'
    ])
    for (const t of tools) expect(t.inputSchema.type).toBe('object')
    const byName = Object.fromEntries(tools.map(t => [t.name, t.annotations]))
    for (const name of ['whoami', 'list_widgets', 'get_widget', 'get_credit_balance', 'get_build_job']) expect(byName[name]!.readOnlyHint).toBe(true)
    for (const name of ['create_widget_from_prompt', 'create_widget_from_code', 'create_widget_from_html', 'update_widget_code', 'rename_widget', 'update_widget_state', 'publish_post']) expect(byName[name]!.readOnlyHint).toBe(false)
    expect(byName.get_widget_authoring_guide!.readOnlyHint).toBe(true)
    expect(byName.get_widget_example!.readOnlyHint).toBe(true)
    // Claude reads tool descriptions, not always the server instructions: the free path
    // must be the stated default, the paid one explicitly not.
    const described = Object.fromEntries((res.result as { tools: { name: string, description: string, title: string }[] }).tools.map(t => [t.name, t]))
    expect(described.create_widget_from_code!.description).toMatch(/DEFAULT WAY TO CREATE A WIDGET/)
    expect(described.create_widget_from_prompt!.description).toMatch(/^NOT the default/)
    expect(described.create_widget_from_prompt!.title).toMatch(/Nexow credits/)
    expect(byName.update_widget_state!.destructiveHint).toBe(true)
    expect(tools.some(t => /delete|remove/.test(t.name))).toBe(false)
  })

  it('throttles per user and app', async () => {
    state.rate = { allowed: false, remaining: 0, retryAfter: '30' }
    const ev = event({ body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
    await expect(handler(ev)).rejects.toMatchObject({ statusCode: 429 })
    expect(ev.node.res.getHeader('retry-after')).toBe('30')
  })

  it('never leaks internal errors to the model', async () => {
    const result = await protocol.handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'boom' } }, {
      info: { name: 'n', title: 'N', version: '1', instructions: '' },
      tools: [{ name: 'boom', title: 'Boom', description: '', inputSchema: { type: 'object' }, annotations: {}, run: async () => { throw new Error('db password is hunter2') } }],
      ctx: async () => ({})
    })
    expect(JSON.stringify(result)).not.toContain('hunter2')
    expect(result).toMatchObject({ result: { isError: true } })
  })
})

describe('tools, scoped to the caller', () => {
  it('whoami returns this account and nobody else', async () => {
    const r = await call('whoami')
    expect(r.data).toEqual({ userId: USER, username: 'alice', displayName: 'Alice', email: 'a@example.com' })
  })

  it('lists only the caller\'s workspaces, dashboards and widgets', async () => {
    const ws = await call('list_workspaces')
    expect(ws.data).toEqual({ workspaces: [{ id: 'ws-1', name: 'Trading', dashboards: [{ id: 'd-1', name: 'Main', widgetCount: 1 }] }] })
    const widgets = await call('list_widgets')
    expect(widgets.data).toEqual({ widgets: [{ id: 'w-1', title: 'Prices', dashboardId: 'd-1', dashboardName: 'Main', status: 'ready', icon: null }] })
    expect(widgets.text).not.toContain('Bob')
    const dashboards = await call('list_dashboards', { workspace_id: 'ws-b' })
    expect(dashboards.isError).toBe(true)
  })

  it('reads state for its own widgets and cannot read another user\'s', async () => {
    expect((await call('get_widget_state', { widget_id: 'w-1' })).data).toEqual({ widgetId: 'w-1', state: { symbols: ['BTC'] } })
    expect((await call('get_widget_state', { widget_id: 'w-b' })).data).toEqual({ widgetId: 'w-b', state: {} })
    expect((await call('get_build_job', { job_id: 'job-b' })).isError).toBe(true)
  })

  it('reports credits as balance minus held', async () => {
    state.tables.credit_accounts![0]!.held = 250
    expect((await call('get_credit_balance')).data).toEqual({ balance: 1000, held: 250, available: 750, plan: 'free' })
  })

  it('validates arguments before touching anything', async () => {
    expect((await call('get_widget_state', {})).isError).toBe(true)
    expect((await call('rename_widget', { widget_id: 'w-1', title: 'x'.repeat(200) })).isError).toBe(true)
    expect((await call('update_widget_state', { widget_id: 'w-1', state: [1, 2] })).isError).toBe(true)
    expect((await call('publish_post', { text: 'hi', visibility: 'everyone' })).isError).toBe(true)
    expect(state.inserted).toEqual([])
  })

  it('writes state only for a widget on the caller\'s dashboards, through the caller\'s client', async () => {
    expect((await call('update_widget_state', { widget_id: 'w-b', state: { x: 1 } })).isError).toBe(true)
    const ok = await call('update_widget_state', { widget_id: 'w-1', state: { symbols: ['ETH'] } })
    expect(ok.data).toEqual({ widgetId: 'w-1', saved: true })
    expect(state.inserted).toMatchObject([{ table: 'user_docs', as: 'user:tok-a', row: { user_id: USER, collection: 'state', doc_id: 'w-1' } }])
  })

  it('renames only widgets on the caller\'s dashboards', async () => {
    expect((await call('rename_widget', { widget_id: 'w-b', title: 'Mine now' })).isError).toBe(true)
    expect((await call('rename_widget', { widget_id: 'w-1', title: 'BTC' })).data).toEqual({ widgetId: 'w-1', title: 'BTC' })
    expect(state.rename).toHaveBeenCalledTimes(1)
    expect(state.rename).toHaveBeenCalledWith(expect.anything(), USER, 'd-1', 'w-1', 'BTC')
  })

  it('takes the empty widget back off the dashboard when queueing the build fails', async () => {
    state.queue.mockRejectedValueOnce(new Error('jobs table down'))
    const r = await call('create_widget_from_prompt', { prompt: 'Show the BTC price' })
    expect(r.isError).toBe(true)
    expect(r.text).not.toContain('jobs table down')
    expect(state.remove).toHaveBeenCalledWith(expect.anything(), USER, 'd-1', 'new-widget')
  })

  it('serves the authoring guide page by page', async () => {
    const first = await call('get_widget_authoring_guide', {})
    expect(first.text).toMatch(/^Page 1 of (\d+)/)
    const pages = Number(/^Page 1 of (\d+)/.exec(first.text)![1])
    expect(pages).toBeGreaterThan(1)
    expect(first.text).toContain('index.js')
    const last = await call('get_widget_authoring_guide', { page: pages })
    expect(last.text).toContain('(last page)')
    expect((await call('get_widget_authoring_guide', { page: pages + 1 })).isError).toBe(true)
  })

  it('puts the phone-first bar in the guide and serves reference widgets', async () => {
    expect((await call('get_widget_authoring_guide', {})).text).toContain('PHONE-FIRST QUALITY BAR')
    const list = await call('get_widget_example', {})
    const examples = (list.data!.examples as { slug: string, approxTokens: number }[])
    expect(examples.map(e => e.slug)).toContain('water')
    expect(examples.every(e => e.approxTokens > 1000)).toBe(true)
    expect((await call('get_widget_example', { slug: 'water' })).text).toContain('nexow:mobile-ready')
    expect((await call('get_widget_example', { slug: 'nope' })).isError).toBe(true)
  })

  it('puts a Claude artifact (a whole HTML page) on the dashboard as a widget that replays it', async () => {
    const page = '<!DOCTYPE html><html><head><title>Pomodoro</title><style>body{margin:0}</style></head><body><main id="m"></main><script>document.getElementById("m").textContent="ok"</script></body></html>'
    const r = await call('create_widget_from_html', { html: page })
    expect(r.isError).toBeFalsy()
    expect(state.addWidget).toHaveBeenCalledWith(expect.anything(), USER, 'd-1', { title: 'Pomodoro' })
    const [, input] = state.persist.mock.calls[0]!
    expect(input.code).toMatch(/^\/\/ nexow:mobile-ready/)
    expect(input.code).toContain('export async function render(ctx)')
    expect(input.code).toContain(JSON.stringify(page).replace(/</g, '\\u003c'))
    expect((await call('create_widget_from_html', { html: 'export async function render(ctx) {}' })).isError).toBe(true)
  })

  it('wraps an HTML page sent to create_widget_from_code instead of storing an unparseable entry', async () => {
    await call('create_widget_from_code', { title: 'Page', code: '<!doctype html><body><p>hi</p></body>' })
    const [, input] = state.persist.mock.calls[0]!
    expect(input.code).toContain('nexow:html-artifact')
  })

  it('creates a widget from code without spending credits or queueing a build', async () => {
    state.tables.credit_accounts![0]!.balance = 0
    const r = await call('create_widget_from_code', { title: 'Clock', code: 'export async function render(ctx) {}' })
    expect(r.isError).toBeFalsy()
    expect(r.data).toMatchObject({ widgetId: 'new-widget', dashboardId: 'd-1', versionId: 'v-new', files: ['index.js'] })
    // A bare render() misses the phone-first bar: the result says what to fix.
    expect((r.data!.qualityIssues as string[]).join(' ')).toContain('nexow:mobile-ready')
    expect(r.data!.next).toMatch(/update_widget_code/)
    expect(state.addWidget).toHaveBeenCalledWith(expect.anything(), USER, 'd-1', { title: 'Clock' })
    const [db, input] = state.persist.mock.calls[0]!
    expect(db).toBeTruthy()
    expect(input).toMatchObject({ userId: USER, widgetId: 'new-widget', code: 'export async function render(ctx) {}', usage: null })
    expect(state.queue).not.toHaveBeenCalled()
  })

  it('accepts a multi-file tree and refuses unsafe or entry-less ones', async () => {
    const ok = await call('create_widget_from_code', { title: 'Multi', files: [{ path: 'lib/util.js', code: 'export const a = 1' }, { path: 'index.js', code: 'import "./lib/util.js"' }] })
    expect(ok.data).toMatchObject({ files: ['index.js', 'lib/util.js'] })
    expect((await call('create_widget_from_code', { title: 'x', files: [{ path: '../evil.js', code: 'x' }, { path: 'index.js', code: 'x' }] })).isError).toBe(true)
    expect((await call('create_widget_from_code', { title: 'x', files: [{ path: 'lib/a.js', code: 'x' }] })).isError).toBe(true)
    expect((await call('create_widget_from_code', { title: 'x' })).isError).toBe(true)
    expect((await call('create_widget_from_code', { title: 'x', code: 'y'.repeat(300_001) })).isError).toBe(true)
    expect(state.persist).toHaveBeenCalledTimes(1)
  })

  it('takes the box back off the dashboard when saving the code fails', async () => {
    state.persist.mockRejectedValueOnce(new Error('write failed'))
    expect((await call('create_widget_from_code', { title: 'Clock', code: 'x' })).isError).toBe(true)
    expect(state.remove).toHaveBeenCalledWith(expect.anything(), USER, 'd-1', 'new-widget')
  })

  // A tree with a backend goes online as a Nexow build's does: the guide Claude reads says
  // "it deploys by itself once your files are committed".
  const APP_TREE = [
    { path: 'index.js', code: 'export async function render(ctx) {}' },
    { path: 'app.json', code: '{"name":"Clock"}' },
    { path: 'backend/index.js', code: 'export default {}' }
  ]

  it('deploys a backend Claude wrote, holding what needs the owner\'s yes', async () => {
    state.deploy.mockResolvedValueOnce({ ok: true, deployment: { status: 'active', slug: 'clock', manifest: { name: 'Clock', permissions: { ai: true }, jobs: { tick: { schedule: '1h' } }, heldRoutes: { feed: 'public' } } } })
    const r = await call('create_widget_from_code', { title: 'Clock', files: APP_TREE })
    expect(r.isError).toBeFalsy()
    expect(state.deploy).toHaveBeenCalledTimes(1)
    expect(state.deploy.mock.calls[0]![0]).toMatchObject({ userId: USER, widgetId: 'new-widget', versionId: 'v-new', holdRisky: true, autoSlug: true })
    expect(r.data!.backend).toMatchObject({ status: 'active', slug: 'clock', heldRoutes: ['feed'], aiJobsNeedOwnerApproval: true })
    expect((r.data!.backend as { next: string }).next).toMatch(/owner/)
  })

  it('reports a refused deploy so Claude can fix it, and keeps the widget', async () => {
    state.deploy.mockResolvedValueOnce({ ok: false, reason: 'invalidManifest', status: 400, message: 'app.json: name is required', issues: ['name: required'] })
    const r = await call('update_widget_code', { widget_id: 'w-1', files: APP_TREE })
    expect(r.isError).toBeFalsy()
    expect(r.data!.backend).toMatchObject({ status: 'not_deployed', reason: 'invalidManifest', issues: ['name: required'] })
    state.deploy.mockRejectedValueOnce(new Error('engine exploded'))
    const crashed = await call('create_widget_from_code', { title: 'Clock', files: APP_TREE })
    expect(crashed.isError).toBeFalsy()
    expect(crashed.data!.backend).toMatchObject({ status: 'not_deployed' })
    expect(state.remove).not.toHaveBeenCalled()
  })

  it('says so instead of deploying where backends cannot run, and leaves frontend-only widgets alone', async () => {
    state.engine = 'off'
    const off = await call('create_widget_from_code', { title: 'Clock', files: APP_TREE })
    expect(off.data!.backend).toMatchObject({ status: 'unavailable' })
    state.engine = 'wfp'
    const plain = await call('create_widget_from_code', { title: 'Clock', code: 'export async function render(ctx) {}' })
    expect(plain.data!.backend).toBeUndefined()
    expect(state.deploy).not.toHaveBeenCalled()
  })

  it('saves new code as a version, only for the caller\'s widgets', async () => {
    expect((await call('update_widget_code', { widget_id: 'w-b', code: 'x' })).isError).toBe(true)
    const r = await call('update_widget_code', { widget_id: 'w-1', code: 'export async function render() {}', note: 'Dark mode' })
    expect(r.data).toMatchObject({ widgetId: 'w-1', versionId: 'v-new', files: ['index.js'] })
    expect(Array.isArray(r.data!.qualityIssues)).toBe(true)
    expect(state.persist).toHaveBeenCalledTimes(1)
    expect(state.persist.mock.calls[0]![1]).toMatchObject({ widgetId: 'w-1', userText: 'Dark mode' })
  })

  it('publishes a post as the caller with the chosen audience', async () => {
    const r = await call('publish_post', { text: 'Built with Claude', visibility: 'followers' })
    expect(r.isError).toBeFalsy()
    expect(state.inserted).toMatchObject([{ table: 'profile_posts', as: 'user:tok-a', row: { profile_id: USER, body: 'Built with Claude', kind: 'text', visibility: 'followers' } }])
  })

  it('creates a widget on the active dashboard and queues its build', async () => {
    const r = await call('create_widget_from_prompt', { prompt: 'Show the BTC price' })
    expect(r.data).toMatchObject({ widgetId: 'new-widget', dashboardId: 'd-1', jobId: 'job-1', status: 'queued' })
    expect(state.addWidget).toHaveBeenCalledWith(expect.anything(), USER, 'd-1', { title: undefined })
    const [db, jobDb, userId, input] = state.queue.mock.calls[0]!
    expect(userId).toBe(USER)
    expect(input).toMatchObject({ widgetId: 'new-widget', prompt: 'Show the BTC price' })
    expect(db).not.toBe(jobDb)
  })

  it('refuses to build without credits, and on someone else\'s dashboard', async () => {
    state.tables.credit_accounts![0]!.balance = 0
    expect((await call('create_widget_from_prompt', { prompt: 'x' })).isError).toBe(true)
    state.tables.credit_accounts![0]!.balance = 100
    expect((await call('create_widget_from_prompt', { prompt: 'x', dashboard_id: 'd-b' })).isError).toBe(true)
    expect(state.queue).not.toHaveBeenCalled()
  })

  it('says plainly when 2FA hides the account from an aal1 token', async () => {
    state.factors = [{ status: 'verified' }]
    const r = await call('list_widgets')
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/two-factor/)
    state.claimsByToken['tok-a'] = claims({ aal: 'aal2' })
    expect((await call('list_widgets')).isError).toBeFalsy()
  })
})

describe('connected-app tokens stay at /mcp', () => {
  const jwt = (payload: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`

  it('recognises tokens minted for an OAuth client', () => {
    expect(embed.isConnectedAppToken(jwt({ sub: 'u', client_id: 'claude' }))).toBe(true)
    expect(embed.isConnectedAppToken(jwt({ sub: 'u' }))).toBe(false)
    expect(embed.isConnectedAppToken('not-a-jwt')).toBe(false)
  })

  it('refuses them on the mobile Bearer routes', async () => {
    const token = jwt({ sub: 'u', client_id: 'claude' })
    expect(() => embed.assertNotConnectedAppToken(token)).toThrow(/MCP connector/)
    await expect(embed.userIdFromBearerToken(token)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('refuses them on the mobile post embed, which reads through the token\'s RLS', async () => {
    const { readPostEmbed, readCommentEmbed } = await import('~~/server/utils/postEmbed')
    const token = jwt({ sub: 'u', client_id: 'claude' })
    const ev = event({ method: 'GET', url: '/api/mobile/posts/p-1/embed', token })
    await expect(readPostEmbed(ev, 'p-1')).rejects.toMatchObject({ statusCode: 403 })
    await expect(readCommentEmbed(ev, 'c-1')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('accepts only OAuth tokens from our issuer as an MCP caller', () => {
    expect(auth.acceptedMcpClaims(claims() as never, ISSUER)).toMatchObject({ ok: true, userId: USER, clientId: 'claude-client' })
    expect(auth.acceptedMcpClaims(claims({ client_id: '' }) as never, ISSUER)).toMatchObject({ ok: false })
    expect(auth.acceptedMcpClaims(claims({ aud: ['authenticated', 'other'] }) as never, ISSUER)).toMatchObject({ ok: true })
    expect(auth.acceptedMcpClaims(null, ISSUER)).toMatchObject({ ok: false })
  })
})
