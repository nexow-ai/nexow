// @vitest-environment node
// Every server handler, called by an anonymous visitor on a deployment where every feature is
// configured, must refuse with 401 or 403. The exceptions are PUBLIC below, each with the reason
// it is open: a new route that answers strangers fails here until someone lists it on purpose.
//
// /api/connections/* and /api/embeds/* are gated once, by server/middleware/4.connectionAuth.ts,
// so for those the test checks that the middleware covers the path instead of calling the handler.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import * as h3 from 'h3'
import { needsConnectionAuth } from '~~/server/middleware/4.connectionAuth'

/** Open to anonymous callers by design. Paths are relative to server/: `*` is one segment,
 *  `**` any depth, `{a,b}` either. */
const PUBLIC: Record<string, string> = {
  'api/health.get.ts': 'liveness probe',
  'api/docs/changelog.get.ts': 'public release notes',
  'api/dao/config.get.ts': 'public client config (feature flags, program ids)',
  'api/marketplace/config.get.ts': 'public client config',
  'api/push/key.get.ts': 'the VAPID public key',
  'api/dao/{overview,stats,people}.get.ts': 'public DAO read-outs from the chain mirror; nothing per-user',
  'api/dao/{bounties,nxw}/index.get.ts': 'public DAO read-outs from the chain mirror; nothing per-user',
  'api/dao/treasury/history.get.ts': 'public DAO read-out from the chain',
  'api/dao/proposals/index.get.ts': 'public ballots; the caller\'s own vote is added when signed in',
  'api/dao/proposals/*/index.get.ts': 'public ballot; the caller\'s own vote is added when signed in',
  'api/dao/proposals/*/refresh.post.ts': 'permissionless chain sync, throttled per proposal',
  'api/public-*/**': 'the public snapshot pages (/u, /p, /r, /s): RLS decides what anon sees',
  'api/mobile/posts/*/embed.get.ts': 'RLS-scoped read: anon gets public posts only',
  'api/mobile/comments/*/embed.get.ts': 'RLS-scoped read: follows its post visibility',
  'api/mobile/assets/*/try.get.ts': 'the public store preview of a listing',
  'api/auth/exists.post.ts': 'sign-up form check (rate limited)',
  'api/auth/username.post.ts': 'sign-up form check (rate limited)',
  'api/auth/confirmed.post.ts': 'sign-up form check (rate limited)',
  'api/auth/desktop.get.ts': 'desktop sign-in return: redirects only to 127.0.0.1 with a validated port, state and code',
  'api/contact.post.ts': 'anonymous contact form (rate limited)',
  'api/newsletter.post.ts': 'anonymous newsletter sign-up (rate limited)',
  'api/community/report.post.ts': 'anonymous bug report (rate limited)',
  'api/rum.post.ts': 'anonymous performance beacon',
  'api/errors.post.ts': 'anonymous error beacon',
  'api/widgets/prewarm.post.ts': 'a no-op kept for older clients',
  'api/google/callback.get.ts': 'OAuth redirect target; the state cookie is the check',
  'api/widget-app/tickets/*.post.ts': 'the one-time ticket in the link is the credential',
  'api/connections/image.get.ts': 'widget <img> src from the sandbox (no cookie); SSRF-guarded, rate limited',
  'api/connections/video.get.ts': 'widget <video> src from the sandbox (no cookie); SSRF-guarded, rate limited',
  'api/connections/video-relay.get.ts': 'widget <video> src from the sandbox (no cookie); SSRF-guarded, rate limited',
  'api/maps/**': 'widget map tiles from the sandbox (no cookie); fixed upstream, rate limited',
  'api/billing/webhook.post.ts': 'Stripe webhook: signature-verified (billingWebhook tests)',
  'api/phones/twilio/**': 'Twilio webhooks: signature-verified (phones tests)',
  'api/calls/livekit-webhook.post.ts': 'LiveKit webhook: signature-verified (calls tests)',
  'routes/[username]/**': 'published widget APIs and apps, served to anonymous consumers',
  'routes/widget-app/**': 'an installed app\'s icon, manifest and service worker',
  'routes/embed/mobile/sw.js.get.ts': 'service worker script',
  'routes/sitemap.xml.ts': 'sitemap',
  'routes/.well-known/**': 'app links and OAuth discovery documents'
}

/** Handlers in a file with no method suffix that act on POST. */
const METHOD: Record<string, string> = { 'routes/mcp.ts': 'POST' }

/** Every feature switched on, so a route reaches its auth check instead of a 503. */
const ENV: Record<string, string> = {
  NUXT_OPENROUTER_API_KEY: 'sk-test',
  NUXT_LIVEKIT_API_KEY: 'lk-key',
  NUXT_LIVEKIT_API_SECRET: 'lk-secret-lk-secret-lk-secret-lk-secret',
  NUXT_PUBLIC_LIVEKIT_URL: 'wss://livekit.example.com',
  NUXT_KWAMI_AGENT_SECRET: 'agent-secret-agent-secret-agent-secret',
  NUXT_WIDGET_APPS_SIGNING_KEY: 'signing-key-signing-key-signing-key-signing-key',
  GOOGLE_MAPS_API_KEY: 'maps-key',
  STRIPE_SECRET_KEY: 'sk_test_x',
  STRIPE_WEBHOOK_SECRET: 'whsec_x',
  TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
  TWILIO_AUTH_TOKEN: 'twilio-token',
  TWILIO_API_KEY_SID: 'SK00000000000000000000000000000000',
  TWILIO_API_KEY_SECRET: 'twilio-secret',
  TWILIO_WEBHOOK_BASE_URL: 'https://nexow.example.com',
  GENYMOTION_API_TOKEN: 'geny-token',
  GENYMOTION_GOLDEN_IMAGE_UUID: '11111111-1111-4111-8111-111111111111',
  GENYMOTION_HARDWARE_PROFILE_UUID: '11111111-1111-4111-8111-111111111111'
}

const config = vi.hoisted(() => ({
  public: { supabase: { url: 'http://supabase.test', key: 'anon' }, siteUrl: 'http://localhost:3000' },
  supabase: { secretKey: 'service' },
  openrouterApiKey: 'sk-test',
  widgetAppsSigningKey: 'signing-key-signing-key-signing-key-signing-key'
}))

// A Supabase client that answers every query with "nothing", and no signed-in user anywhere.
const emptyClient = vi.hoisted(() => () => {
  const result = { data: null, error: null, count: 0 }
  const chain = (): unknown => new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? (resolve: (v: unknown) => void) => resolve(result) : chain()),
    apply: () => chain()
  })
  return {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }), getClaims: async () => ({ data: null, error: { message: 'no session' } }) },
    from: () => chain(), rpc: () => chain(), storage: { from: () => chain() }, channel: () => chain(),
    functions: { invoke: async () => result }
  }
})

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: async () => null,
  serverSupabaseSession: async () => null,
  serverSupabaseClient: async () => emptyClient(),
  serverSupabaseServiceRole: () => emptyClient()
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => emptyClient() }))
vi.mock('#imports', () => ({ useRuntimeConfig: () => config }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => config }))
// pg's CommonJS entry breaks when vitest loads it next to the mocks above; no route here reaches a socket.
vi.mock('pg', () => { class Client {} class Pool {} return { default: { Client, Pool }, Client, Pool } })
vi.mock('~~/server/utils/dao/settings', async (importOriginal) => {
  const real = await importOriginal<typeof import('~~/server/utils/dao/settings')>()
  const on = (event?: h3.H3Event) => ({ ...real.daoSettings(event), enabled: true })
  return { ...real, daoSettings: on, requireDao: on }
})

const SERVER = join(__dirname, '../../server')

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? routeFiles(path) : name.endsWith('.ts') ? [relative(SERVER, path)] : []
  })
}
const FILES = [...routeFiles(join(SERVER, 'api')), ...routeFiles(join(SERVER, 'routes'))].sort()

function globToRegExp(glob: string): RegExp {
  const body = glob
    .replace(/[.+?^$()|[\]\\]/g, '\\$&')
    .replace(/\{([^}]*)\}/g, (_m, alts: string) => `(?:${alts.split(',').join('|')})`)
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*')
  return new RegExp(`^${body}$`)
}
const PUBLIC_RES = Object.keys(PUBLIC).map((glob) => [glob, globToRegExp(glob)] as const)
const isPublic = (file: string) => PUBLIC_RES.some(([, re]) => re.test(file))

const SAMPLE_UUID = '11111111-1111-4111-8111-111111111111'

function routeOf(file: string): { method: string; path: string; params: Record<string, string> } {
  let rel = file.replace(/^api\//, '/api/').replace(/^routes\//, '/').replace(/\.ts$/, '')
  const suffix = /\.(get|post|put|patch|delete|options|head)$/.exec(rel)
  if (suffix) rel = rel.slice(0, -suffix[0].length)
  rel = rel.replace(/\/index$/, '') || '/'
  const params: Record<string, string> = {}
  const path = rel.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, (_m, name: string) => {
    const value = /id$|lineage/i.test(name) ? SAMPLE_UUID : 'sample'
    params[name] = value
    return value
  })
  return { method: METHOD[file] ?? (suffix?.[1] ?? 'get').toUpperCase(), path, params }
}

/** The status an anonymous request ends with: a thrown error's, else the response's. */
async function anonymousStatus(file: string): Promise<number | string> {
  const { method, path, params } = routeOf(file)
  const mod = (await import(/* @vite-ignore */ join(SERVER, file))) as { default?: unknown }
  const handler = mod.default as ((event: h3.H3Event) => unknown) | undefined
  if (typeof handler !== 'function') return 'no default handler'
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = path
  req.headers.host = 'localhost:3000'
  const event = h3.createEvent(req, new ServerResponse(req))
  event.context.params = params
  ;(event.context as { cloudflare?: unknown }).cloudflare = { env: ENV }
  try {
    await Promise.race([
      Promise.resolve(handler(event)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('handler did not settle in 5s')), 5000))
    ])
    return event.node.res.statusCode
  } catch (error) {
    const e = error as { statusCode?: number; status?: number; message?: string }
    return e.statusCode ?? e.status ?? `threw: ${e.message}`
  }
}

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  for (const [name, value] of Object.entries(h3)) if (!(name in g)) g[name] = value
  g.useRuntimeConfig = () => config
  g.defineNitroPlugin = (plugin: unknown) => plugin
  g.defineCachedEventHandler = h3.defineEventHandler
  g.defineCachedFunction = (fn: unknown) => fn
  g.useStorage = () => ({ getItem: async () => null, setItem: async () => {}, removeItem: async () => {} })
  // A route that reaches the network before checking who is calling is a finding, not a pass.
  vi.stubGlobal('fetch', async () => { throw new Error('outbound fetch in the auth matrix') })
  g.$fetch = async () => { throw new Error('outbound $fetch in the auth matrix') }
})
afterAll(() => vi.unstubAllGlobals())

describe('the auth matrix', () => {
  it('finds the routes', () => {
    expect(FILES.length).toBeGreaterThan(250)
    expect(FILES).toContain('routes/.well-known/assetlinks.json.get.ts')
  })

  it('lists no PUBLIC entry that matches nothing', () => {
    const stale = PUBLIC_RES.filter(([, re]) => !FILES.some((file) => re.test(file))).map(([glob]) => glob)
    expect(stale).toEqual([])
  })

  const gated = FILES.filter((file) => /^api\/(connections|embeds)\//.test(file) && !isPublic(file))
  it.each(gated)('%s is behind the connection sign-in middleware', (file) => {
    expect(needsConnectionAuth(routeOf(file).path)).toBe(true)
  })

  const checked = FILES.filter((file) => !isPublic(file) && !gated.includes(file))
  it.each(checked)('%s refuses an anonymous caller', async (file) => {
    expect([401, 403]).toContain(await anonymousStatus(file))
  }, 15_000)
})
