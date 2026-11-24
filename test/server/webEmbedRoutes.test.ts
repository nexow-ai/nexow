// @vitest-environment node
//
// The three web-embed routes: `embeds/web/{check,server,remote-browser}.post`.
//
// Every one of them takes a URL from the request body and makes THIS SERVER fetch it.
// That is a request-forgery primitive handed to whoever can reach the endpoint, so the
// interesting behaviour is not the happy path — it is everything the routes refuse:
//
//   * the private-address gate must fire BEFORE the network call, not after. A route
//     that 400s on `https://169.254.169.254/…` only after issuing the request has
//     already leaked the instance metadata to whatever sits in front of it. Each
//     hostile-URL case therefore asserts the rejection AND that fetch was never
//     called. The gate itself lives in `server/utils/webEmbeds.ts` (covered by
//     test/server/webEmbeds.test.ts); what is pinned here is that the routes actually
//     stand behind it rather than reaching around it;
//   * `server` and `remote-browser` return content and burn a paid browser session, so
//     they are signed-in AND plan-gated, and both refusals have to land before the body
//     is even read — neither an anonymous nor an unentitled caller must reach the fetch
//     at all. The plan check is the server's own, read from billing state: the client
//     decides what to OFFER, this decides what gets SERVED;
//   * `check` is deliberately the odd one out (no auth — it is only ever consulted by
//     the guard middleware's rate limiter), which is why its response is header-shaped:
//     an origin, a final URL, and a block reason. It must never grow a body-carrying
//     field, and it must never consult the session either, or the widget picker breaks;
//   * an upstream HTTP failure is summarised, never forwarded. A 500 from the target
//     site or from the browser agent carries that server's error page — stack traces,
//     internal hostnames, connection strings — and the caller gets an HTTP status and
//     nothing else. Several tests feed poisoned error bodies in and assert none of it
//     comes back;
//   * the credentials these routes spend are the operator's (or, for Browserbase, ones
//     the caller handed over). They must reach exactly one host and come back in no
//     answer and no error, down every failure branch. That is asserted per call, not
//     just on the happy path;
//   * `check` derives the ancestor origin it tests the site's frame policy against from
//     the request itself (Origin, then X-Forwarded-*, then Host). Get that wrong and
//     every site looks embeddable — or none do — so all the fallback rungs are pinned;
//   * the remote-browser answer is a URL the client will put in an iframe, so the
//     PROVIDER's response is distrusted too: a viewer URL pointing at loopback is
//     refused, and the paid session is released rather than left running;
//   * a caller must not be able to name the machine this server talks to. The provider
//     config comes from the deployment only — body fields that look like config are
//     ignored.
//
// Three KNOWN GAPs are pinned as tests rather than left as prose, each marked and each
// carrying the assertion to flip when the gap closes: the URL guard never re-runs on the
// URL a redirect actually landed on; a THROWN transport error (as opposed to an error
// STATUS) is relayed to the caller verbatim by `server` and `remote-browser`; and the
// Browserbase error path does echo the provider's own message text.
//
// Nothing is stubbed between the route and the guard: `server/utils/webEmbeds.ts` is
// the real module here, and only `globalThis.fetch` is replaced. "fetch was never
// called" is consequently a statement about the real gate, not about a mock.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { createEvent, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

// ---- auth + runtime config -------------------------------------------------------

const authState = vi.hoisted(() => ({
  user: { sub: 'user-1' } as { sub?: string } | null,
  /** How many times the route asked who the caller is — 0 is a claim about `check`. */
  calls: 0,
  /** An auth backend that errors rather than answering "nobody". */
  fail: null as Error | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => {
    authState.calls++
    if (authState.fail) throw authState.fail
    return authState.user
  })
}))

// `useRuntimeConfig()` is an auto-import; the Nuxt unimport transform rewrites the bare
// call into an import from `#app/nuxt`, so that is the module to replace.
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => cfgState.runtimeConfig }))

// ---- entitlement -------------------------------------------------------------------
//
// The paid rungs read the caller's plan from billing state. Both halves of that read
// are stubbed — the service-role client (there is no database here) and the tier query
// — so what these tests pin is that the ROUTES stand behind the gate and in what order,
// not how a plan is derived. That rule lives in app/billing/entitlements.ts and is
// covered by its own unit tests.

const tierState = vi.hoisted(() => ({
  tier: 'sponsor' as 'free' | 'supporter' | 'sponsor',
  /** How many times the route asked what the caller's plan is — 0 is a claim about `check`. */
  calls: 0
}))

// The two memory tables (migration 0214) behind a tiny in-memory PostgREST: off by
// default, so every route runs its fail-soft "no memory" path exactly as it does on a
// deployment whose migration has not landed yet. `missing` answers like that
// deployment does — PGRST205, the table is not in the schema cache.
const dbState = vi.hoisted(() => {
  type Row = Record<string, unknown>
  const state = {
    enabled: false,
    missing: false,
    tables: {} as Record<string, Row[]>,
    fake() {
      return {
        from(table: string) {
          const rows = () => (state.tables[table] ??= [])
          const filters: [string, unknown][] = []
          const missingError = { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` }
          const matches = (r: Row) => filters.every(([k, v]) => r[k] === v)
          const builder = {
            select: () => builder,
            eq(k: string, v: unknown) {
              filters.push([k, v])
              return builder
            },
            order: () => builder,
            limit: () => builder,
            // A list read (`select(...).eq(...)…` awaited without maybeSingle).
            then(resolve: (v: { data: Row[] | null, error: unknown }) => void) {
              if (state.missing) return resolve({ data: null, error: missingError })
              resolve({ data: rows().filter(matches).map((r) => ({ ...r })), error: null })
            },
            delete() {
              const chain = {
                eq(k: string, v: unknown) {
                  filters.push([k, v])
                  return chain
                },
                select: () => chain,
                then(resolve: (v: { data: Row[] | null, error: unknown }) => void) {
                  if (state.missing) return resolve({ data: null, error: missingError })
                  const gone = rows().filter(matches)
                  state.tables[table] = rows().filter((r) => !matches(r))
                  resolve({ data: gone, error: null })
                }
              }
              return chain
            },
            async maybeSingle() {
              if (state.missing) return { data: null, error: missingError }
              return { data: rows().find(matches) ?? null, error: null }
            },
            async upsert(row: Row, opts: { onConflict: string }) {
              if (state.missing) return { error: missingError }
              const keys = opts.onConflict.split(',')
              const at = rows().findIndex((r) => keys.every((k) => r[k] === row[k]))
              if (at >= 0) rows()[at] = { ...rows()[at], ...row }
              else rows().push({ ...row })
              return { error: null }
            },
            update(patch: Row) {
              const chain = {
                eq(k: string, v: unknown) {
                  filters.push([k, v])
                  return chain
                },
                select: () => chain,
                then(resolve: (v: { data: Row[] | null, error: unknown }) => void) {
                  if (state.missing) return resolve({ data: null, error: missingError })
                  const hit = rows().filter(matches)
                  for (const r of hit) Object.assign(r, patch)
                  resolve({ data: hit, error: null })
                }
              }
              return chain
            }
          }
          return builder
        }
      }
    }
  }
  return state
})

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => (dbState.enabled ? dbState.fake() : {}) as never
}))

vi.mock('~~/server/utils/accountTier', () => ({
  readAccountTier: vi.fn(async () => {
    tierState.calls++
    return tierState.tier
  })
}))

// ---- request/response plumbing ---------------------------------------------------
//
// A REAL H3Event. All three routes import their helpers from 'h3' EXPLICITLY rather
// than leaning on Nitro's auto-imports, so a globalThis shim would never be consulted;
// building the event over node req/res stubs makes every helper work for real and lets
// the assertions read the headers that actually landed on the wire.
//
// Only readBody is replaced — the genuine one would drain a request stream nobody wrote.

const h3State = vi.hoisted(() => ({ body: undefined as unknown, readBodyCalls: 0 }))

vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readBody: vi.fn(async () => {
    h3State.readBodyCalls++
    return h3State.body
  })
}))

let lastRes: ServerResponse

function makeEvent(reqHeaders: Record<string, string> = {}): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/'
  for (const [k, v] of Object.entries(reqHeaders)) req.headers[k.toLowerCase()] = v
  lastRes = new ServerResponse(req)
  return createEvent(req, lastRes)
}

const event = (h: Record<string, string> = {}) => makeEvent(h)
const header = (name: string) => lastRes.getHeader(name)

// ---- the network ------------------------------------------------------------------

type Respond = (url: string, init: RequestInit | undefined) => Promise<Response>

const netCalls: { url: string; init: RequestInit | undefined }[] = []
let respond: Respond = async () => new Response('', { status: 200 })

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input.toString()
  netCalls.push({ url, init })
  return await respond(url, init)
})

const realFetch = globalThis.fetch

beforeAll(() => {
  globalThis.fetch = fetchMock as unknown as typeof fetch
  // Belt and braces: if a build ever leaves the bare auto-import unresolved.
  ;(globalThis as Record<string, unknown>).useRuntimeConfig = () => cfgState.runtimeConfig
})

afterAll(() => {
  globalThis.fetch = realFetch
})

type Handler = (event: H3Event) => Promise<any>
let check: Handler
let serverEmbed: Handler
let remoteBrowser: Handler
let release: Handler
let sessions: Handler
let pagesRoute: Handler

beforeAll(async () => {
  check = (await import('~~/server/api/embeds/web/check.post')).default as unknown as Handler
  serverEmbed = (await import('~~/server/api/embeds/web/server.post')).default as unknown as Handler
  remoteBrowser = (await import('~~/server/api/embeds/web/remote-browser.post')).default as unknown as Handler
  release = (await import('~~/server/api/embeds/web/release.post')).default as unknown as Handler
  sessions = (await import('~~/server/api/embeds/web/sessions.post')).default as unknown as Handler
  pagesRoute = (await import('~~/server/api/embeds/web/pages.post')).default as unknown as Handler
})

/** The error a handler threw, for assertions richer than `.rejects.toMatchObject`. */
async function caught(run: () => Promise<unknown>): Promise<any> {
  let thrown: unknown
  let resolved = false
  try {
    await run()
    resolved = true
  } catch (err) {
    thrown = err
  }
  if (resolved) throw new Error('expected the route to reject, but it resolved')
  return thrown
}

/**
 * Everything a caller could conceivably be shown of a thrown error — h3 serialises
 * statusMessage into the status line and message/data into the JSON body — flattened
 * into one string so a secret can be searched for in all of it at once.
 */
function errText(err: any): string {
  return JSON.stringify({
    message: err?.message,
    statusMessage: err?.statusMessage,
    statusText: err?.statusText,
    data: err?.data,
    cause: err?.cause instanceof Error ? err.cause.message : err?.cause,
    stack: err?.stack
  })
}

const headersOf = (init: RequestInit | undefined) => (init?.headers ?? {}) as Record<string, string>

/** Headers + body of one outbound call, as a single string to search for secrets. */
const wireOf = (call: { init: RequestInit | undefined }) =>
  JSON.stringify({ headers: headersOf(call.init), body: String(call.init?.body ?? '') })

const APP_ORIGIN = 'https://app.nexow.test'

beforeEach(() => {
  h3State.body = undefined
  h3State.readBodyCalls = 0
  authState.user = { sub: 'user-1' }
  authState.calls = 0
  authState.fail = null
  tierState.tier = 'sponsor'
  tierState.calls = 0
  dbState.enabled = false
  dbState.missing = false
  dbState.tables = {}
  cfgState.runtimeConfig = {}
  netCalls.length = 0
  fetchMock.mockClear()
  respond = async () => new Response('', { status: 200 })
  // The remote-browser route falls back to process.env when runtimeConfig is empty;
  // neutralise whatever the developer machine happens to export.
  for (const name of [
    'NEXOW_BROWSER_AGENT_ENDPOINT',
    'NEXOW_BROWSER_AGENT_KEY',
    'NEXOW_BROWSER_AGENT_PROVIDER',
    'BROWSERBASE_API_KEY',
    'BROWSERBASE_PROJECT_ID'
  ]) vi.stubEnv(name, '')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

// ---- the shared refusal table -----------------------------------------------------
//
// One list, applied to all three routes. Loopback, RFC1918, carrier-grade NAT, the
// cloud metadata address, the `.local`/`.internal` suffixes, and the tricks that get a
// private address past a naive string check: the URL parser normalises `127.1`,
// `2130706433` and `0x7f000001` back to 127.0.0.1, so they must be refused too.
// Non-HTTPS schemes, embedded credentials and off-443 ports are refused on the same
// grounds — each one is a way to point the fetch somewhere it should not go.
//
// KNOWN GAP, deliberately not asserted here: bracketed IPv6 literals for unique-local
// (`https://[fd00::1]/`) and link-local (`https://[fe80::1]/`) addresses are NOT
// refused today — `isBlockedHostname` tests `startsWith('fc'/'fd'/'fe80:')` against a
// hostname that still carries its brackets, so the check can never match. Only the
// literal `[::1]` is caught, by a separate equality test. Adding those cases below is
// the right move the moment the guard learns to strip the brackets.

const HOSTILE_URLS: unknown[] = [
  'https://localhost/',
  'https://LOCALHOST/admin',
  'https://api.localhost/',
  'https://printer.local/',
  'https://metadata.google.internal/computeMetadata/v1/',
  'https://127.0.0.1/',
  'https://127.1/',
  'https://2130706433/',
  'https://0x7f000001/',
  'https://[::1]/',
  'https://0.0.0.0/',
  'https://10.1.2.3/',
  'https://172.16.0.1/',
  'https://172.31.255.254/',
  'https://192.168.1.1/',
  'https://169.254.169.254/latest/meta-data/iam/security-credentials/',
  'https://100.64.0.1/',
  'http://example.test/',
  'ftp://example.test/',
  'file:///etc/passwd',
  'javascript:alert(1)',
  'https://user:pass@example.test/',
  'https://example.test:8443/',
  'https://example.test:22/',
  'not a url at all',
  '',
  '   ',
  undefined,
  null,
  42,
  true,
  // Non-strings that stringify into a perfectly good URL. The guard is type-strict, so
  // these are refused as missing; the day someone "helpfully" wraps the input in
  // String(), these start reaching the network and this list says so.
  ['https://news.example.test/'],
  { toString: () => 'https://news.example.test/' }
]

// Asserted on all three routes: a 400 alone would also be satisfied by the route
// failing for some unrelated reason further in, so the refusal has to be one of the
// guard's own, and it has to be a curated sentence rather than a relayed one.
const REFUSAL = /Local or private|Only HTTPS|Credentials are not allowed|Custom ports|not valid|Missing web page URL/

// ---- POST /api/embeds/web/check ----------------------------------------------------

describe('POST /api/embeds/web/check', () => {
  /** A HEAD reply that carries a frame policy, so the util needs no second probe. */
  const withCsp = (frameAncestors: string) => async () =>
    new Response('', { status: 200, headers: { 'content-security-policy': `frame-ancestors ${frameAncestors}` } })

  it('reports an embeddable site, and forbids caching the verdict', async () => {
    respond = withCsp(APP_ORIGIN)
    h3State.body = { url: 'https://news.example.test/markets' }

    const res = await check(event({ origin: APP_ORIGIN }))

    expect(res).toEqual({
      url: 'https://news.example.test/markets',
      finalUrl: 'https://news.example.test/markets',
      embeddable: true,
      // What the shared site list now says about the host (see the site-list block).
      hostVerdict: 'framable'
    })
    // The verdict depends on the caller's origin and on headers the target may change
    // at any moment; a cached "embeddable" is a wrong answer waiting to be served.
    expect(header('cache-control')).toBe('no-store')

    // A HEAD, not a GET: the route is inspecting headers, not pulling the page.
    expect(netCalls).toHaveLength(1)
    expect(netCalls[0]!.url).toBe('https://news.example.test/markets')
    // `manual`, not `follow`: the private-host gate only ever sees the URL it is
    // handed, so redirects are followed by hand and re-checked per hop.
    expect(netCalls[0]!.init).toMatchObject({ method: 'HEAD', redirect: 'manual' })
  })

  it('reports the block reason when the target refuses this origin', async () => {
    respond = withCsp("'self'")
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({
      embeddable: false,
      block: { reason: 'frame-ancestors', header: 'content-security-policy' }
    })
  })

  it('answers header-shaped: no page content ever rides along', async () => {
    respond = async () => new Response('<html><body>SECRET PAGE BODY</body></html>', {
      status: 200,
      headers: { 'x-frame-options': 'DENY' }
    })
    h3State.body = { url: 'https://news.example.test/markets' }

    const res = await check(event({ origin: APP_ORIGIN }))

    // `check` is the one route here an anonymous caller can reach, so it must stay a
    // yes/no about headers. Returning bytes would make it a free content proxy. The
    // one addition, `hostVerdict`, is the shared site list's one-word view of the host.
    expect(Object.keys(res).sort()).toEqual(['block', 'embeddable', 'finalUrl', 'hostVerdict', 'url'])
    expect(res.hostVerdict).toBe('blocked')
    expect(JSON.stringify(res)).not.toContain('SECRET PAGE BODY')
  })

  it('refuses every private, loopback and non-HTTPS target WITHOUT touching the network', async () => {
    for (const url of HOSTILE_URLS) {
      h3State.body = { url }
      const err = await caught(() => check(event({ origin: APP_ORIGIN })))
      expect(err, String(url)).toMatchObject({ statusCode: 400 })
      expect(String(err.statusMessage), String(url)).toMatch(REFUSAL)
      expect(netCalls, String(url)).toHaveLength(0)
    }
  })

  it('refuses a body with no url at all, and still forbids caching the refusal', async () => {
    h3State.body = undefined
    await expect(check(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing web page URL'
    })
    expect(netCalls).toHaveLength(0)
    // The header is set before the guard runs, so a rejection carries it too: an
    // intermediary must not be able to serve a stale "bad URL" for a URL that is fine.
    expect(header('cache-control')).toBe('no-store')
  })

  it('does not require a session, and does not even ask who the caller is', async () => {
    // Deliberate: this runs before the embed is even attempted, from the widget picker.
    // It is the reason the route returns no content and the URL gate matters so much.
    // Asking would be a latency cost and a coupling on every picker keystroke, so the
    // claim asserted is the strong one — the auth backend is never consulted at all.
    authState.user = null
    respond = withCsp('*')
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ embeddable: true })
    expect(authState.calls).toBe(0)
    // …and does not price it either. `check` reads headers a browser would read
    // anyway; gating it would only tell an unentitled account less about why the
    // rung it can see is refusing to load.
    expect(tierState.calls).toBe(0)
  })

  it('KNOWN GAP: does not re-check the URL a redirect actually landed on', async () => {
    // The fetch is issued with `redirect: 'follow'`, so the guard only ever inspects the
    // URL the caller sent. A public host that 302s to the metadata address is followed
    // by the real client, and the private final URL is handed back verbatim.
    //
    // Pinned so the hole is visible rather than implied by the absence of a test. When
    // `checkWebEmbed` learns to re-run the guard on `res.url`, flip this to expect a
    // 400 and add the same case to the two signed-in routes.
    const landed = 'https://169.254.169.254/latest/meta-data/'
    respond = async () => {
      const res = new Response('', { status: 200, headers: { 'x-frame-options': 'ALLOWALL' } })
      Object.defineProperty(res, 'url', { value: landed })
      return res
    }
    h3State.body = { url: 'https://redirector.example.test/go' }

    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toEqual({
      url: 'https://redirector.example.test/go',
      finalUrl: landed,
      embeddable: true,
      hostVerdict: 'framable'
    })
  })

  it('summarises an unreachable target instead of relaying the transport error', async () => {
    // The failure text from a server-side fetch names internal hosts and ports. The
    // caller gets a sentence; the details stay here.
    respond = async () => {
      throw new Error('connect ECONNREFUSED 10.4.1.9:443 (upstream pool origin-cache-3)')
    }
    h3State.body = { url: 'https://news.example.test/markets' }

    const res = await check(event({ origin: APP_ORIGIN }))

    expect(res).toMatchObject({
      embeddable: false,
      block: { reason: 'fetch-error', message: 'Nexow could not check this site before embedding it.' }
    })
    const serialised = JSON.stringify(res)
    expect(serialised).not.toContain('ECONNREFUSED')
    expect(serialised).not.toContain('10.4.1.9')
    expect(serialised).not.toContain('origin-cache-3')
    // HEAD, then the GET fallback — both attempted before giving up.
    expect(netCalls.map((c) => c.init?.method)).toEqual(['HEAD', 'GET'])
  })

  it('probes with a ranged GET when HEAD exposes no frame policy', async () => {
    respond = async (_url, init) => (init?.method === 'HEAD'
      ? new Response('', { status: 200 })
      : new Response('', { status: 206, headers: { 'x-frame-options': 'SAMEORIGIN' } }))
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({
      embeddable: false,
      block: { reason: 'x-frame-options', headerValue: 'SAMEORIGIN' }
    })
    expect(netCalls).toHaveLength(2)
    expect(netCalls[1]!.init).toMatchObject({ method: 'GET' })
  })

  it('turns a malformed upstream response into a 400, not a 500', async () => {
    // A response object whose header access blows up with a non-Error value: the
    // handler's fallback message exists for exactly this, and an unhandled throw here
    // would surface as an opaque 500 with a stack in the log-facing body.
    respond = async () => ({
      url: 'https://news.example.test/markets',
      headers: { get() { throw 'kaboom' } }
    } as unknown as Response)
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(check(event({ origin: APP_ORIGIN }))).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid web embed URL'
    })
  })

  describe('the ancestor origin it tests the site against', () => {
    // Whatever this resolves to is the origin the target's frame-ancestors list is
    // matched against. Resolve it wrongly and the verdict is wrong in both directions:
    // sites that would embed get marked blocked, and sites that refuse us get waved
    // through into an iframe that renders blank.

    const allowing = (origin: string) => async () =>
      new Response('', { status: 200, headers: { 'content-security-policy': `frame-ancestors ${origin}` } })

    it('prefers the Origin header', async () => {
      respond = allowing('https://app.nexow.test')
      h3State.body = { url: 'https://news.example.test/' }
      await expect(check(event({
        origin: 'https://app.nexow.test',
        host: 'someone-else.test'
      }))).resolves.toMatchObject({ embeddable: true })
    })

    it('falls back to the forwarded host and proto behind a proxy', async () => {
      respond = allowing('https://app.nexow.test')
      h3State.body = { url: 'https://news.example.test/' }
      await expect(check(event({
        'x-forwarded-host': 'app.nexow.test',
        'x-forwarded-proto': 'https',
        host: 'internal-lb:8080'
      }))).resolves.toMatchObject({ embeddable: true })
    })

    it('assumes https for a bare Host header, and blocks when that origin is not allowed', async () => {
      respond = allowing('https://app.nexow.test')
      h3State.body = { url: 'https://news.example.test/' }
      await expect(check(event({ host: 'app.nexow.test' }))).resolves.toMatchObject({ embeddable: true })

      await expect(check(event({ host: 'evil.test' }))).resolves.toMatchObject({
        embeddable: false,
        block: { reason: 'frame-ancestors' }
      })
    })

    it('assumes http for localhost, and for a request carrying no host at all', async () => {
      respond = allowing('http://localhost:3000')
      h3State.body = { url: 'https://news.example.test/' }
      await expect(check(event({ host: 'localhost:3000' }))).resolves.toMatchObject({ embeddable: true })

      respond = allowing('http://localhost')
      await expect(check(event())).resolves.toMatchObject({ embeddable: true })
    })

    it('lets an explicit x-forwarded-proto beat BOTH defaults', async () => {
      // Neither default is safe to keep once a proxy has spoken: a TLS-terminating
      // proxy in front of a localhost-bound app makes the real origin https, and a
      // plain-http deployment behind a proxy makes it http. Each direction is a
      // different wrong answer, so each is pinned separately.
      respond = allowing('https://localhost:3000')
      h3State.body = { url: 'https://news.example.test/' }
      await expect(check(event({
        host: 'localhost:3000',
        'x-forwarded-proto': 'https'
      }))).resolves.toMatchObject({ embeddable: true })

      respond = allowing('http://app.nexow.test')
      await expect(check(event({
        host: 'app.nexow.test',
        'x-forwarded-proto': 'http'
      }))).resolves.toMatchObject({ embeddable: true })
    })
  })
})

// ---- POST /api/embeds/web/server ---------------------------------------------------

describe('POST /api/embeds/web/server', () => {
  const html = (body: string, headers: Record<string, string> = { 'content-type': 'text/html' }) =>
    async () => new Response(body, { status: 200, headers })

  it('returns a defanged copy of the page for a signed-in caller', async () => {
    respond = html('<html><head><title>Markets</title></head><body><p>Hi</p><script>steal()</script></body></html>')
    h3State.body = { url: 'https://news.example.test/markets' }

    const res = await serverEmbed(event())

    expect(res).toMatchObject({
      url: 'https://news.example.test/markets',
      finalUrl: 'https://news.example.test/markets',
      truncated: false
    })
    expect(res.html).toContain('<base href="https://news.example.test/markets">')
    expect(res.html).toContain("script-src 'none'")
    expect(res.html.toLowerCase()).not.toContain('<script')
    expect(res.html).toContain('<p>Hi</p>')
    expect(header('cache-control')).toBe('no-store')
  })

  it('refuses an anonymous caller BEFORE reading the body or opening a socket', async () => {
    authState.user = null
    h3State.body = { url: 'https://169.254.169.254/latest/meta-data/' }

    await expect(serverEmbed(event())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Sign in to use server service'
    })
    expect(h3State.readBodyCalls).toBe(0)
    expect(netCalls).toHaveLength(0)
    // Not entitled to ask, so never asked.
    expect(tierState.calls).toBe(0)
  })

  it('refuses an unentitled caller with 402 BEFORE reading the body or opening a socket', async () => {
    h3State.body = { url: 'https://news.example.test/markets' }

    // Every paid plan has the rung now; only Free is refused.
    for (const tier of ['free'] as const) {
      tierState.tier = tier
      const err = await caught(() => serverEmbed(event()))
      expect(err, tier).toMatchObject({
        statusCode: 402,
        statusMessage: 'Server service needs the Lite plan',
        data: { error: 'plan_required', feature: 'serverPreview', requiredTier: 'supporter', tier }
      })
    }
    // A refusal that has already spent the fetch is not a refusal.
    expect(h3State.readBodyCalls).toBe(0)
    expect(netCalls).toHaveLength(0)
  })

  it('refuses every private, loopback and non-HTTPS target WITHOUT touching the network', async () => {
    for (const url of HOSTILE_URLS) {
      h3State.body = { url }
      const err = await caught(() => serverEmbed(event()))
      expect(err, String(url)).toMatchObject({ statusCode: 400 })
      expect(String(err.statusMessage), String(url)).toMatch(REFUSAL)
      expect(netCalls, String(url)).toHaveLength(0)
    }
  })

  it('reports an upstream failure by status alone — never its error body', async () => {
    // A 5xx page from the target is the target's internal state: stack frames, private
    // hostnames, sometimes a connection string. None of it is ours to forward.
    respond = async () => new Response(
      JSON.stringify({
        stack: 'at Pool.query (/srv/app/db.js:42)',
        db: 'postgres://svc:hunter2@10.9.0.7:5432/prod'
      }),
      { status: 500, headers: { 'content-type': 'text/html' } }
    )
    h3State.body = { url: 'https://news.example.test/markets' }

    const err = await caught(() => serverEmbed(event()))

    expect(err).toMatchObject({ statusCode: 400, statusMessage: 'Server preview failed with HTTP 500' })
    const serialised = JSON.stringify({ message: err.message, statusMessage: err.statusMessage, data: err.data })
    expect(serialised).not.toContain('hunter2')
    expect(serialised).not.toContain('10.9.0.7')
    expect(serialised).not.toContain('/srv/app/db.js')
  })

  it('refuses to render anything that is not HTML', async () => {
    // The result is injected into a document. A PDF, a zip or an image would be
    // reinterpreted as markup by the client, so the content type is a gate, not a hint.
    // (The gate is a substring test, so a type that merely CONTAINS "text/html" in a
    // parameter slips through. Not asserted: the target could simply have declared
    // text/html anyway, and the output is defanged and CSP'd either way.)
    for (const type of ['application/pdf', 'application/octet-stream', 'image/svg+xml', 'application/json']) {
      respond = html('%PDF-1.7', { 'content-type': type })
      h3State.body = { url: 'https://news.example.test/file' }
      await expect(serverEmbed(event()), type).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Server preview only supports HTML pages'
      })
    }
  })

  it('accepts the HTML content types real sites actually send', async () => {
    // The counterpart to the gate above: parameters, casing and the XHTML type are all
    // ordinary, and rejecting them would make the whole mode useless on real pages.
    for (const type of ['text/html', 'text/html; charset=utf-8', 'TEXT/HTML', 'application/xhtml+xml']) {
      respond = html('<html><body><p>ok</p></body></html>', { 'content-type': type })
      h3State.body = { url: 'https://news.example.test/markets' }
      const res = await serverEmbed(event())
      expect(res.html, type).toContain('<p>ok</p>')
    }
  })

  it('refuses an oversize page on its declared length, before pulling the body', async () => {
    // The streaming cap is a backstop. A truthful content-length is refused up front so
    // a 50MB page never gets read into this process's heap at all.
    respond = async () => new Response('<html><body>small</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html', 'content-length': '900000' }
    })
    h3State.body = { url: 'https://news.example.test/huge' }

    await expect(serverEmbed(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Server preview is too large'
    })
    // Set before the try, so a refusal is uncacheable too.
    expect(header('cache-control')).toBe('no-store')
  })

  it('refuses a page too large to inline, pointing at the remote browser instead', async () => {
    respond = html(`<html><body>${'x'.repeat(600_000)}</body></html>`)
    h3State.body = { url: 'https://news.example.test/huge' }

    await expect(serverEmbed(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('too large for static mode')
    })
  })

  it('still returns a locked-down document when the target sends no body at all', async () => {
    // A bodyless 200 takes the non-streaming path. The result is still injected into a
    // document, so it has to arrive with the CSP and base tags rather than as bare ''.
    respond = async () => new Response(null, { status: 200, headers: { 'content-type': 'text/html' } })
    h3State.body = { url: 'https://news.example.test/empty' }

    const res = await serverEmbed(event())

    expect(res.truncated).toBe(false)
    expect(res.html).toContain("script-src 'none'")
    expect(res.html).toContain('<base href="https://news.example.test/empty">')
  })

  it('KNOWN GAP: relays a thrown transport error to the caller verbatim', async () => {
    // Note the difference from "reports an upstream failure by status alone": an error
    // STATUS is summarised to "HTTP 500", but an error THROWN by fetch is an Error, and
    // the route's catch uses
    // `err.message` as the statusMessage with no filtering. Whatever the runtime put in
    // there — resolved addresses, egress pool names — goes out on the status line.
    //
    // Pinned as the current contract. When the route learns to summarise transport
    // failures the way `check` does, this should become a generic-message assertion.
    respond = async () => { throw new Error('connect ECONNREFUSED 10.4.1.9:443 (egress-pool-3)') }
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(serverEmbed(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'connect ECONNREFUSED 10.4.1.9:443 (egress-pool-3)'
    })
  })

  it('falls back to a generic message when the failure is not an Error', async () => {
    respond = async () => { throw 'socket hang up' }
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(serverEmbed(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Server preview failed'
    })
  })
})

// ---- POST /api/embeds/web/remote-browser -------------------------------------------

describe('POST /api/embeds/web/remote-browser', () => {
  const AGENT = 'https://agent.example.test/sessions'

  const configured = () => {
    cfgState.runtimeConfig = {
      browserAgentEndpoint: AGENT,
      browserAgentKey: 'agent-key',
      browserAgentProvider: 'test-agent'
    }
  }

  it('starts a session and hands back the viewer URL', async () => {
    configured()
    respond = async () => new Response(
      JSON.stringify({ viewerUrl: 'https://viewer.example.test/s/abc', expiresAt: '2026-08-01T00:00:00Z' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(remoteBrowser(event())).resolves.toEqual({
      url: 'https://news.example.test/markets',
      viewerUrl: 'https://viewer.example.test/s/abc',
      provider: 'test-agent',
      expiresAt: '2026-08-01T00:00:00Z'
    })
    expect(header('cache-control')).toBe('no-store')
    expect(netCalls).toHaveLength(1)
    expect(netCalls[0]!.url).toBe(AGENT)
    expect(netCalls[0]!.init).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({ authorization: 'Bearer agent-key' })
    })
    // The agent is asked for an embeddable viewer, not a driveable socket — the client
    // has nothing that can speak the latter.
    expect(JSON.parse(String(netCalls[0]!.init!.body))).toMatchObject({
      url: 'https://news.example.test/markets',
      mode: 'interactive',
      transport: 'viewer'
    })
  })

  it('takes its provider config from the deployment only — never from the request body', async () => {
    // The body is attacker-controlled for any signed-in caller. If any of these were
    // read, one POST would turn this server into an authenticated request forgery
    // engine pointed wherever the caller likes, with a header of the caller's choosing.
    // Nothing is configured, so the only correct answer is "unavailable".
    h3State.body = {
      url: 'https://news.example.test/markets',
      endpoint: 'https://evil.example.test/sessions',
      apiKey: 'attacker-key',
      browserAgentEndpoint: 'https://evil.example.test/sessions',
      browserAgentKey: 'attacker-key',
      browserbaseApiKey: 'attacker-bb-key',
      provider: 'evil'
    }
    await expect(remoteBrowser(event())).rejects.toMatchObject({ statusCode: 503 })
    expect(netCalls).toHaveLength(0)

    // A project id on its own is not a credential and must not switch the provider on.
    h3State.body = { url: 'https://news.example.test/markets', browserbase: { projectId: 'p-1' } }
    await expect(remoteBrowser(event())).rejects.toMatchObject({ statusCode: 503 })
    expect(netCalls).toHaveLength(0)
  })

  it('prefers the self-hosted agent, and only falls to Browserbase when it is half-configured', async () => {
    // Both configured: the operator's own agent wins, and no request is made to a third
    // party (nor is the operator's Browserbase quota spent) behind their back.
    cfgState.runtimeConfig = {
      browserAgentEndpoint: AGENT,
      browserAgentKey: 'agent-key',
      browserbaseApiKey: 'operator-bb-key'
    }
    respond = async () => new Response(JSON.stringify({ viewerUrl: 'https://viewer.example.test/s/agent' }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(remoteBrowser(event())).resolves.toMatchObject({
      viewerUrl: 'https://viewer.example.test/s/agent'
    })
    expect(netCalls.map((c) => c.url)).toEqual([AGENT])

    // An endpoint with no key is not a usable agent. Rather than 503, the Browserbase
    // key takes over — so a half-finished agent rollout silently changes provider.
    netCalls.length = 0
    cfgState.runtimeConfig = { browserAgentEndpoint: AGENT, browserbaseApiKey: 'operator-bb-key' }
    respond = async () => new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })

    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'The cloud browser could not start'
    })
    expect(netCalls.map((c) => c.url)).toEqual(['https://api.browserbase.com/v1/sessions'])
  })

  it('refuses an anonymous caller BEFORE reading the body or opening a socket', async () => {
    configured()
    authState.user = null
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Sign in to use remote browser'
    })
    expect(h3State.readBodyCalls).toBe(0)
    expect(netCalls).toHaveLength(0)
    expect(tierState.calls).toBe(0)
  })

  it('refuses an unentitled caller with 402 BEFORE reading the body or opening a socket', async () => {
    // Fully configured AND a caller carrying their own key: neither buys a way past
    // the gate. The key decides who PAYS for a session, not who may open one.
    configured()
    h3State.body = {
      url: 'https://news.example.test/markets',
      browserbase: { apiKey: 'caller-key', projectId: 'caller-project' }
    }

    // Lite (supporter) and up get the cloud browser; only Free is refused.
    for (const tier of ['free'] as const) {
      tierState.tier = tier
      const err = await caught(() => remoteBrowser(event()))
      expect(err, tier).toMatchObject({
        statusCode: 402,
        statusMessage: 'Remote browser needs the Lite plan',
        data: { error: 'plan_required', feature: 'remoteBrowser', requiredTier: 'supporter', tier }
      })
    }
    expect(h3State.readBodyCalls).toBe(0)
    expect(netCalls).toHaveLength(0)
  })

  it('refuses every private, loopback and non-HTTPS target WITHOUT touching the network', async () => {
    // Fully configured, so a failure here would be the gate being skipped rather than
    // the route being switched off.
    configured()
    for (const url of HOSTILE_URLS) {
      h3State.body = { url }
      const err = await caught(() => remoteBrowser(event()))
      expect(err, String(url)).toMatchObject({ statusCode: 400 })
      expect(String(err.statusMessage), String(url)).toMatch(REFUSAL)
      expect(netCalls, String(url)).toHaveLength(0)
    }
  })

  it('answers 503 — not 400 — when no provider is configured', async () => {
    // A distinct status because it is an operator problem, not a caller problem: the
    // client shows "remote browser unavailable" rather than "bad URL".
    h3State.body = { url: 'https://news.example.test/markets' }
    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 503,
      statusMessage: 'Remote browser is not configured'
    })
    expect(netCalls).toHaveLength(0)
  })

  it('accepts the agent endpoint from the environment when runtimeConfig is empty', async () => {
    vi.stubEnv('NEXOW_BROWSER_AGENT_ENDPOINT', 'https://env-agent.example.test/sessions')
    vi.stubEnv('NEXOW_BROWSER_AGENT_KEY', 'env-key')
    vi.stubEnv('NEXOW_BROWSER_AGENT_PROVIDER', 'env-agent')
    respond = async () => new Response(JSON.stringify({ viewerUrl: 'https://viewer.example.test/s/env' }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(remoteBrowser(event())).resolves.toMatchObject({
      viewerUrl: 'https://viewer.example.test/s/env',
      provider: 'env-agent'
    })
    expect(netCalls[0]!.url).toBe('https://env-agent.example.test/sessions')
  })

  it('will not call an agent endpoint that is not HTTPS or not a URL', async () => {
    h3State.body = { url: 'https://news.example.test/markets' }

    cfgState.runtimeConfig = { browserAgentEndpoint: 'http://agent.example.test/s', browserAgentKey: 'k' }
    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Remote browser endpoint must be HTTPS'
    })

    cfgState.runtimeConfig = { browserAgentEndpoint: 'agent.example.test/s', browserAgentKey: 'k' }
    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Remote browser endpoint is not valid'
    })
    expect(netCalls).toHaveLength(0)
  })

  it('clamps the viewport the caller asks for', async () => {
    configured()
    respond = async () => new Response(JSON.stringify({ viewerUrl: 'https://viewer.example.test/s/1' }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })

    // A caller-chosen viewport is a caller-chosen memory allocation on a machine we pay
    // for; oversize and undersize both get pulled back to the supported range.
    h3State.body = { url: 'https://news.example.test/', viewport: { width: 99_999, height: 4 } }
    await remoteBrowser(event())
    expect(JSON.parse(String(netCalls[0]!.init!.body))).toMatchObject({ viewport: { width: 1600, height: 320 } })

    netCalls.length = 0
    h3State.body = { url: 'https://news.example.test/', viewport: { width: 'wide', height: null } }
    await remoteBrowser(event())
    expect(JSON.parse(String(netCalls[0]!.init!.body))).toMatchObject({ viewport: { width: 960, height: 640 } })

    netCalls.length = 0
    h3State.body = { url: 'https://news.example.test/' }
    await remoteBrowser(event())
    expect(JSON.parse(String(netCalls[0]!.init!.body))).toMatchObject({ viewport: { width: 960, height: 640 } })
  })

  it('reports an agent failure by status alone — never its error body', async () => {
    configured()
    respond = async () => new Response(
      JSON.stringify({ error: 'pool exhausted', node: 'browser-worker-07.internal', token: 'bb_live_SECRET' }),
      { status: 500, headers: { 'content-type': 'application/json' } }
    )
    h3State.body = { url: 'https://news.example.test/markets' }

    const err = await caught(() => remoteBrowser(event()))

    expect(err).toMatchObject({ statusCode: 400, statusMessage: 'Remote browser failed with HTTP 500' })
    const serialised = JSON.stringify({ message: err.message, statusMessage: err.statusMessage, data: err.data })
    expect(serialised).not.toContain('bb_live_SECRET')
    expect(serialised).not.toContain('browser-worker-07.internal')
  })

  it('never hands the operator agent key back, down any branch', async () => {
    // The bearer token is the operator's, and this route is reachable by every signed-in
    // account. One error path that interpolates it — an "auth failed for Bearer x" style
    // message — would publish it. Each distinct failure shape is swept, plus the success
    // answer, which is the easiest place to leak it by widening the returned object.
    configured()
    h3State.body = { url: 'https://news.example.test/markets' }

    const branches: [string, Respond][] = [
      ['error status', async () => new Response('{"error":"boom"}', {
        status: 500, headers: { 'content-type': 'application/json' }
      })],
      ['transport throw', async () => { throw new Error('socket closed by agent.example.test') }],
      ['unparseable answer', async () => new Response('<<not json>>', { status: 200 })],
      ['loopback viewer', async () => new Response(JSON.stringify({ viewerUrl: 'https://127.0.0.1/live' }), {
        status: 200, headers: { 'content-type': 'application/json' }
      })]
    ]
    for (const [label, r] of branches) {
      respond = r
      const err = await caught(() => remoteBrowser(event()))
      expect(err, label).toMatchObject({ statusCode: 400 })
      // Guard against a vacuous search: whatever the route did say is in the haystack.
      expect(errText(err), label).toContain(String(err.statusMessage))
      expect(errText(err), label).not.toContain('agent-key')
    }

    netCalls.length = 0
    respond = async () => new Response(JSON.stringify({ viewerUrl: 'https://viewer.example.test/s/ok' }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })
    const res = await remoteBrowser(event())
    expect(JSON.stringify(res)).not.toContain('agent-key')
    // ...while the request that DID carry it went to the one host it was issued for.
    expect(netCalls.map((c) => c.url)).toEqual([AGENT])
    expect(wireOf(netCalls[0]!)).toContain('agent-key')
  })

  it('KNOWN GAP: relays a thrown transport error to the caller verbatim', async () => {
    // Same gap as on the server route, and the reason the sweep above uses a benign
    // message: an Error thrown out of fetch becomes the statusMessage unedited. Only a
    // non-Error throw gets the generic text (the test below).
    configured()
    respond = async () => { throw new Error('connect ETIMEDOUT 10.2.0.4:443 (agent-pool-b)') }
    h3State.body = { url: 'https://news.example.test/markets' }

    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'connect ETIMEDOUT 10.2.0.4:443 (agent-pool-b)'
    })
  })

  it('distrusts the agent\'s answer: a loopback or non-HTTPS viewer URL is refused', async () => {
    configured()
    // Whatever comes back goes straight into an iframe in the user's browser. A
    // compromised or misconfigured agent must not be able to aim that at the user's own
    // machine, or downgrade it to plaintext.
    for (const viewerUrl of [
      'https://127.0.0.1:9222/devtools/inspector.html',
      'https://localhost/live',
      'https://192.168.0.10/live',
      'http://viewer.example.test/s/1',
      'not-a-url'
    ]) {
      respond = async () => new Response(JSON.stringify({ viewerUrl }), {
        status: 200, headers: { 'content-type': 'application/json' }
      })
      h3State.body = { url: 'https://news.example.test/markets' }
      const err = await caught(() => remoteBrowser(event()))
      expect(err, viewerUrl).toMatchObject({ statusCode: 400 })
      expect(String(err.statusMessage), viewerUrl).toMatch(/viewer URL/)
    }
  })

  it('falls back to a generic message when the failure is not an Error', async () => {
    configured()
    respond = async () => { throw 'socket hang up' }
    h3State.body = { url: 'https://news.example.test/markets' }

    // Not a 503: only the literal "not configured" sentinel means the provider is
    // absent, and a bare string must not be mistaken for it.
    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Remote browser failed'
    })
  })

  it('rejects an agent that offers only a websocket, or no viewer at all', async () => {
    configured()
    respond = async () => new Response(JSON.stringify({ websocketUrl: 'wss://agent.example.test/s/1' }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })
    h3State.body = { url: 'https://news.example.test/markets' }
    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('WebSocket URL but no embeddable viewer URL')
    })

    respond = async () => new Response('not json', { status: 200 })
    await expect(remoteBrowser(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Remote browser did not return a viewer URL'
    })
  })

  describe('the Browserbase provider', () => {
    // Reached when no self-hosted agent is configured but a Browserbase key is — either
    // the operator's, or one the caller supplied with the request.
    const BB_CREATE = 'https://api.browserbase.com/v1/sessions'
    const BB_SESSION = 'https://api.browserbase.com/v1/sessions/bb-1'
    const BB_DEBUG = 'https://api.browserbase.com/v1/sessions/bb-1/debug'
    const WD_CREATE = 'https://selenium.browserbase.com/wd/session'
    const WD_NAVIGATE = 'https://selenium.browserbase.com/wd/session/wd-1/url'

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

    /** The whole four-call dance, with any one leg replaceable by a failure. */
    const browserbase = (viewer: string, broken: Record<string, () => Response> = {}): Respond => async (url) => {
      const override = broken[url]
      if (override) return override()
      if (url === BB_CREATE) {
        return json({
          id: 'bb-1',
          seleniumRemoteUrl: 'https://selenium.browserbase.com/wd',
          signingKey: 'sign-1',
          expiresAt: '2026-08-01T00:00:00Z'
        })
      }
      if (url === WD_CREATE) return json({ value: { sessionId: 'wd-1' } })
      if (url === WD_NAVIGATE) return json({ value: null })
      if (url === BB_DEBUG) return json({ debuggerFullscreenUrl: viewer })
      if (url === BB_SESSION) return json({ ok: true })
      throw new Error(`unexpected fetch to ${url}`)
    }

    const LIVE_VIEW = 'https://www.browserbase.com/sessions/bb-1/live'

    it('uses the key the caller supplied in preference to the operator\'s', async () => {
      cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key', browserbaseProjectId: 'operator-project' }
      respond = browserbase(LIVE_VIEW)
      h3State.body = {
        url: 'https://news.example.test/markets',
        browserbase: { apiKey: '  caller-key  ', projectId: ' caller-project ' }
      }

      await expect(remoteBrowser(event())).resolves.toEqual({
        url: 'https://news.example.test/markets',
        // navbar=false: the embed is a viewport, not a browser the user can drive elsewhere.
        viewerUrl: 'https://www.browserbase.com/sessions/bb-1/live?navbar=false',
        provider: 'browserbase',
        expiresAt: '2026-08-01T00:00:00Z',
        // Handed back so the client can release the session on teardown rather than
        // leaving a metered browser idling until its timeout.
        sessionId: 'bb-1',
        // The plain browser got through; the residential proxy was not needed.
        proxied: false
      })
      expect(netCalls[0]!.init).toMatchObject({
        headers: expect.objectContaining({ 'x-bb-api-key': 'caller-key' })
      })
      expect(JSON.parse(String(netCalls[0]!.init!.body))).toMatchObject({ projectId: 'caller-project' })
    })

    it('falls back to the operator key, and to no project id', async () => {
      vi.stubEnv('BROWSERBASE_API_KEY', 'env-bb-key')
      respond = browserbase(LIVE_VIEW)
      h3State.body = { url: 'https://news.example.test/markets' }

      await expect(remoteBrowser(event())).resolves.toMatchObject({ provider: 'browserbase' })
      expect(netCalls[0]!.init).toMatchObject({
        headers: expect.objectContaining({ 'x-bb-api-key': 'env-bb-key' })
      })
      expect(JSON.parse(String(netCalls[0]!.init!.body))).not.toHaveProperty('projectId')
    })

    it('releases the paid session when the live view URL is unusable', async () => {
      // Bailing out without releasing leaves a browser running on someone's bill until
      // it times out, and does it once per attempt.
      cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
      respond = browserbase('https://127.0.0.1:9222/devtools')
      h3State.body = { url: 'https://news.example.test/markets' }

      await expect(remoteBrowser(event())).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Remote browser viewer URL cannot target a local/private host'
      })

      const release = netCalls.find((c) => c.url === BB_SESSION)
      expect(release).toBeTruthy()
      expect(release!.init).toMatchObject({ method: 'POST' })
      expect(JSON.parse(String(release!.init!.body))).toEqual({ status: 'REQUEST_RELEASE' })
    })

    it('releases the paid session when any leg of the dance fails', async () => {
      // The release only fires once a session id exists, and every step after creation
      // can fail. Each one that does not release is a browser billed until it times out.
      cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
      for (const leg of [WD_CREATE, WD_NAVIGATE, BB_DEBUG]) {
        netCalls.length = 0
        respond = browserbase(LIVE_VIEW, { [leg]: () => json({ message: 'nope' }, 500) })
        h3State.body = { url: 'https://news.example.test/markets' }

        await expect(remoteBrowser(event()), leg).rejects.toMatchObject({ statusCode: 400 })
        // A failed NAVIGATION is the site's doing, so it earns one retry through the
        // residential proxy — two sessions, both handed back. Infrastructure legs fail
        // at once: retrying them would only spend a second browser on the same fault.
        const sessions = leg === WD_NAVIGATE ? 2 : 1
        expect(netCalls.filter((c) => c.url === BB_CREATE), leg).toHaveLength(sessions)
        expect(netCalls.filter((c) => c.url === BB_SESSION), leg).toHaveLength(sessions)
      }
    })

    it('says "at capacity" for a spent quota or a full house, never the provider\'s own words', async () => {
      // The provider's text is not ours to relay — here it names the operator's billing
      // org to any signed-in caller. A 402/429 from Browserbase is a wait-and-retry, so
      // it reaches the client as our 429; it must never read as OUR plan refusal (402).
      cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
      respond = async () => json({ message: 'quota exceeded for org acct_9f2 (billing-internal)' }, 402)
      h3State.body = { url: 'https://news.example.test/markets' }

      const err = await caught(() => remoteBrowser(event()))
      expect(err).toMatchObject({ statusCode: 429, statusMessage: 'The cloud browser is at capacity — try again in a minute' })
      expect(errText(err)).not.toContain('acct_9f2')
      expect(errText(err)).not.toContain('operator-key')
      // No session was created, so nothing to release.
      expect(netCalls).toHaveLength(1)
      expect(netCalls[0]!.url).toBe(BB_CREATE)
    })

    it('sends the API key to Browserbase\'s API and nowhere else, and never returns it', async () => {
      // Two secrets move through this flow: the API key (the caller's here) and the
      // per-session signing key Browserbase issues. The WebDriver host gets the signing
      // key only — handing it the API key would spend the caller's account from a host
      // that has no business holding it — and neither secret belongs in the answer, which
      // goes back to a browser.
      cfgState.runtimeConfig = {}
      respond = browserbase(LIVE_VIEW)
      h3State.body = {
        url: 'https://news.example.test/markets',
        browserbase: { apiKey: 'caller-key', projectId: 'caller-project' }
      }

      const res = await remoteBrowser(event())

      expect(JSON.stringify(res)).not.toContain('caller-key')
      expect(JSON.stringify(res)).not.toContain('sign-1')
      expect(netCalls.length).toBeGreaterThan(1)
      for (const call of netCalls) {
        const host = new URL(call.url).host
        if (host === 'api.browserbase.com') {
          expect(headersOf(call.init)['x-bb-api-key'], call.url).toBe('caller-key')
          expect(wireOf(call), call.url).not.toContain('sign-1')
        } else {
          expect(host, call.url).toBe('selenium.browserbase.com')
          expect(wireOf(call), call.url).not.toContain('caller-key')
          expect(headersOf(call.init)['x-bb-signing-key'], call.url).toBe('sign-1')
        }
      }
    })

    it('never hands a Browserbase key back, down any branch', async () => {
      cfgState.runtimeConfig = {}
      const body = {
        url: 'https://news.example.test/markets',
        browserbase: { apiKey: 'caller-key', projectId: 'caller-project' }
      }
      const branches: [string, Respond][] = [
        ['create rejected', browserbase(LIVE_VIEW, { [BB_CREATE]: () => json({ message: 'denied' }, 401) })],
        ['session unusable', browserbase(LIVE_VIEW, { [BB_CREATE]: () => json({ id: 'bb-1' }) })],
        ['webdriver refused', browserbase(LIVE_VIEW, { [WD_CREATE]: () => json({ message: 'busy' }, 500) })],
        ['no webdriver id', browserbase(LIVE_VIEW, { [WD_CREATE]: () => json({ value: {} }) })],
        ['navigation refused', browserbase(LIVE_VIEW, { [WD_NAVIGATE]: () => json({ message: 'blocked' }, 500) })],
        ['no live view', browserbase(LIVE_VIEW, { [BB_DEBUG]: () => json({}) })],
        ['loopback live view', browserbase('https://10.0.0.5/devtools')],
        ['transport throw', async () => { throw new Error('reset by peer') }]
      ]
      for (const [label, r] of branches) {
        respond = r
        h3State.body = body
        const err = await caught(() => remoteBrowser(event()))
        expect([400, 502], label).toContain(err.statusCode)
        expect(errText(err), label).toContain(String(err.statusMessage))
        expect(errText(err), label).not.toContain('caller-key')
        expect(errText(err), label).not.toContain('sign-1')
      }
    })
  })
})

// ---- what the two signed-in routes share -------------------------------------------

// ---- release ------------------------------------------------------------------------
//
// The hang-up. Everything about this route is shaped by WHEN it runs: on widget
// teardown, when nobody is watching and nobody can act on a failure. So it never
// throws for an unreachable provider — it reports `released: false` and lets the
// session's own timeout be the backstop. What it does still refuse is a session id
// that isn't one: the id is interpolated into a provider URL, so a value carrying a
// path would aim the release POST somewhere else entirely.

describe('POST /api/embeds/web/release', () => {
  /** The provider's record of a session: RUNNING, and opened for `owner`. */
  const ownedBy = (owner: string): Respond => async (_url, init) =>
    new Response(JSON.stringify(init?.method === 'GET' ? { status: 'RUNNING', userMetadata: { nexowOwner: owner } } : {}), { status: 200 })

  it('asks the provider to release the session and reports it', async () => {
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
    respond = ownedBy('user-1')
    h3State.body = { sessionId: 'bb-session-1' }

    await expect(release(event())).resolves.toEqual({ released: true })
    // Whose it is first, then the hang-up.
    expect(netCalls.map((c) => c.init?.method)).toEqual(['GET', 'POST'])
    expect(netCalls[1]!.url).toBe('https://api.browserbase.com/v1/sessions/bb-session-1')
    expect(JSON.parse(String(netCalls[1]!.init!.body))).toEqual({ status: 'REQUEST_RELEASE' })
  })

  it('refuses to release a session that is not the caller\'s', async () => {
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
    respond = ownedBy('someone-else')
    h3State.body = { sessionId: 'bb-session-1', widgetId: 'w-1' }

    await expect(release(event())).resolves.toEqual({ released: false })
    // Looked up, never released, and nothing of theirs noted into our memory.
    expect(netCalls.map((c) => c.init?.method)).toEqual(['GET'])
  })

  it('answers rather than throws when the provider is unreachable', async () => {
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
    respond = async () => {
      throw new Error('ECONNREFUSED 10.0.0.5:443')
    }
    h3State.body = { sessionId: 'bb-session-1' }

    // Teardown is not a moment to hand the user an error they cannot act on.
    await expect(release(event())).resolves.toEqual({ released: false })
  })

  it('reports honestly when there is no key to release the session with', async () => {
    h3State.body = { sessionId: 'bb-session-1' }

    await expect(release(event())).resolves.toEqual({ released: false })
    expect(netCalls).toHaveLength(0)
  })

  it('refuses a session id that is not one, without calling the provider', async () => {
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }

    for (const sessionId of [
      undefined,
      '',
      '../../sessions/someone-elses',
      'bb-1/../../v1/projects',
      'https://evil.test/x',
      'short',
      'a'.repeat(129)
    ]) {
      h3State.body = { sessionId }
      await expect(release(event()), String(sessionId)).resolves.toEqual({ released: false })
    }
    expect(netCalls).toHaveLength(0)
  })

  it('needs a sign-in, but no plan: a lapsed plan must not leave a browser billing', async () => {
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
    h3State.body = { sessionId: 'bb-session-1' }

    authState.user = null
    await expect(release(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(netCalls).toHaveLength(0)

    authState.user = { sub: 'user-1' }
    tierState.tier = 'free'
    respond = ownedBy('user-1')
    await expect(release(event())).resolves.toEqual({ released: true })
  })

  it('never hands the operator key back, down any branch', async () => {
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
    respond = async () => new Response('{"error":"no such session operator-key"}', { status: 404 })
    h3State.body = { sessionId: 'bb-session-1' }

    const answer = await release(event())
    expect(JSON.stringify(answer)).not.toContain('operator-key')
  })
})

describe('the routes that spend money', () => {
  const signedIn: [string, () => Handler][] = [
    ['server', () => serverEmbed],
    ['remote-browser', () => remoteBrowser]
  ]

  it('does not turn an auth backend failure into a successful embed', async () => {
    // `serverSupabaseUser` rejects on a malformed or expired token rather than returning
    // null. That throw is deliberately outside the try/catch, so it stays a 500 instead
    // of being rewritten into the routes' own 400 — a caller must never be able to read
    // "preview failed" and conclude the URL was the problem, and the work must not run.
    for (const [name, handler] of signedIn) {
      authState.fail = new Error('AuthApiError: invalid JWT')
      h3State.body = { url: 'https://news.example.test/markets' }
      netCalls.length = 0
      h3State.readBodyCalls = 0

      const err = await caught(() => handler()(event()))

      expect(String(err?.message), name).toContain('invalid JWT')
      expect(err?.statusCode, name).toBeUndefined()
      expect(h3State.readBodyCalls, name).toBe(0)
      expect(netCalls, name).toHaveLength(0)
    }
  })

  it('asks who the caller is exactly once, before anything else happens', async () => {
    for (const [name, handler] of signedIn) {
      authState.user = null
      authState.calls = 0
      h3State.body = { url: 'https://news.example.test/markets' }

      await expect(handler()(event()), name).rejects.toMatchObject({ statusCode: 401 })
      expect(authState.calls, name).toBe(1)
      // The 401 lands before the response headers are touched, so nothing about the
      // refusal depends on the route having got as far as its own setup.
      expect(header('cache-control'), name).toBeUndefined()
    }
  })
})

// ---- what the routes remember (migration 0214) ------------------------------------------
//
// Two memories, pinned separately because they belong to different people:
//
//   * the SHARED site list — a host on record as refusing to be framed is answered from
//     the list, without asking the site, so a widget can start in the cloud browser at
//     once; a site that only let the cloud browser in through the residential proxy is
//     remembered as needing it, for everyone;
//   * the PRIVATE per-widget memory — the Browserbase context holding that widget's
//     logins, and the page it was last on. Looked up by (account, widget, key scope)
//     server-side; nothing about it is read from the body but the widget id.

describe('the shared site list', () => {
  const SITES = 'web_embed_sites'
  const denyAll = async () => new Response('', { status: 200, headers: { 'x-frame-options': 'DENY' } })
  const framable = async () => new Response('', {
    status: 200,
    headers: { 'content-security-policy': `frame-ancestors ${APP_ORIGIN}` }
  })
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString()

  beforeEach(() => {
    dbState.enabled = true
  })

  it('learns a site that refuses every embedder, and answers the next check without asking it', async () => {
    respond = denyAll
    h3State.body = { url: 'https://bank.example.test/login' }
    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ embeddable: false, hostVerdict: 'blocked' })
    expect(dbState.tables[SITES]).toEqual([expect.objectContaining({ host: 'bank.example.test', verdict: 'blocked' })])

    // Another page of the same host, from another caller: answered from the list.
    netCalls.length = 0
    h3State.body = { url: 'https://bank.example.test/accounts' }
    const res = await check(event({ origin: APP_ORIGIN }))
    expect(res).toMatchObject({
      url: 'https://bank.example.test/accounts',
      embeddable: false,
      block: { reason: 'x-frame-options', headerValue: 'DENY' },
      hostVerdict: 'blocked',
      known: true
    })
    expect(netCalls).toHaveLength(0)
    // Still nobody asked who is calling — the list changes nothing about that.
    expect(authState.calls).toBe(0)
  })

  it('stores hosts and verdicts only — never who asked', async () => {
    respond = denyAll
    h3State.body = { url: 'https://bank.example.test/login?user=alice' }
    await check(event({ origin: APP_ORIGIN }))
    const row = dbState.tables[SITES]![0]!
    expect(Object.keys(row).sort()).toEqual(['block', 'checked_at', 'host', 'updated_at', 'verdict'])
    expect(JSON.stringify(row)).not.toContain('alice')
  })

  it('turns a host mixed the moment one of its pages frames, and from then on checks it live', async () => {
    dbState.tables[SITES] = [{ host: 'maps.example.test', verdict: 'blocked', block: { reason: 'x-frame-options', message: 'x', headerValue: 'DENY' }, needs_proxy: false, checked_at: daysAgo(10) }]
    respond = framable
    h3State.body = { url: 'https://maps.example.test/embed' }
    // Ten days old: past the list's word, so the site is asked again.
    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ embeddable: true, hostVerdict: 'mixed' })
    expect(dbState.tables[SITES]![0]).toMatchObject({ verdict: 'mixed' })

    netCalls.length = 0
    respond = denyAll
    h3State.body = { url: 'https://maps.example.test/' }
    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ embeddable: false, hostVerdict: 'mixed' })
    expect(netCalls.length).toBeGreaterThan(0)
  })

  it('does not share a block that names the origins it allows — that one is about the asker', async () => {
    respond = async () => new Response('', {
      status: 200,
      headers: { 'content-security-policy': 'frame-ancestors https://partner.example.test' }
    })
    h3State.body = { url: 'https://widgets.example.test/' }
    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ embeddable: false, hostVerdict: 'mixed' })
  })

  it('learns nothing from a site it could not reach', async () => {
    respond = async () => { throw new Error('ECONNRESET') }
    h3State.body = { url: 'https://down.example.test/' }
    const res = await check(event({ origin: APP_ORIGIN }))
    expect(res).not.toHaveProperty('hostVerdict')
    expect(dbState.tables[SITES] ?? []).toEqual([])
  })

  it('re-verifies a day-old verdict in the background while still answering from the list', async () => {
    dbState.tables[SITES] = [{ host: 'bank.example.test', verdict: 'blocked', block: { reason: 'x-frame-options', message: 'x', headerValue: 'DENY' }, needs_proxy: false, checked_at: daysAgo(2) }]
    respond = denyAll
    h3State.body = { url: 'https://bank.example.test/' }
    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ known: true })
    // No waitUntil on a bare test event, so the re-check ran inline.
    expect(netCalls.length).toBeGreaterThan(0)
    expect(Date.parse(String(dbState.tables[SITES]![0]!.checked_at))).toBeGreaterThan(Date.now() - 60_000)
  })

  it('keeps answering live when the list does not exist yet', async () => {
    dbState.missing = true
    respond = denyAll
    h3State.body = { url: 'https://bank.example.test/' }
    await expect(check(event({ origin: APP_ORIGIN }))).resolves.toMatchObject({ embeddable: false, hostVerdict: 'blocked' })
  })
})

describe('a widget\'s remembered cloud browser', () => {
  const SESSIONS = 'web_browser_sessions'
  const SITES = 'web_embed_sites'
  const BB_CREATE = 'https://api.browserbase.com/v1/sessions'
  const BB_CONTEXTS = 'https://api.browserbase.com/v1/contexts'

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

  /** A Browserbase whose sessions are bb-1, bb-2…, with a scriptable page probe and
   *  a debug view that reports `page` as the page the session is on. */
  function browserbase(opts: { probe?: (n: number) => unknown, create?: (n: number) => Response | null, page?: string } = {}): Respond {
    let sessions = 0
    let creates = 0
    return async (url, init) => {
      if (url === BB_CONTEXTS) return json({ id: `ctx-${netCalls.filter((c) => c.url === BB_CONTEXTS).length}` })
      if (url === BB_CREATE) {
        const scripted = opts.create?.(++creates)
        if (scripted) return scripted
        sessions++
        return json({ id: `bb-session-${sessions}`, seleniumRemoteUrl: `https://selenium.browserbase.com/wd${sessions}`, signingKey: 'k', expiresAt: '2026-11-14T13:00:00Z' })
      }
      const wd = url.match(/wd(\d+)\/session(.*)$/)
      if (wd) {
        if (wd[2] === '') return json({ value: { sessionId: `wd-${wd[1]}` } })
        if (wd[2]!.endsWith('/url')) return json({ value: null })
        if (wd[2]!.endsWith('/execute/sync')) return json({ value: opts.probe?.(Number(wd[1])) ?? { status: 200, title: 'ok', text: 'ok', textLength: 2 } })
      }
      if (url.endsWith('/debug')) {
        return json({ debuggerFullscreenUrl: 'https://www.browserbase.com/devtools/live', pages: [{ url: opts.page ?? 'https://news.example.test/', title: 'News — front page' }] })
      }
      if (/\/sessions\/bb-session-\d+$/.test(url)) {
        return json(init?.method === 'GET' ? { status: 'RUNNING', userMetadata: { nexowOwner: 'user-1' } } : { ok: true })
      }
      throw new Error(`unexpected fetch to ${url}`)
    }
  }

  const bodiesTo = (url: string) => netCalls.filter((c) => c.url === url).map((c) => JSON.parse(String(c.init?.body ?? '{}')))
  const navigations = () => netCalls.filter((c) => c.url.endsWith('/url')).map((c) => JSON.parse(String(c.init!.body)).url)

  beforeEach(() => {
    dbState.enabled = true
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
  })

  it('gives a widget its own context on first open, and the same one every time after', async () => {
    respond = browserbase()
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await remoteBrowser(event())
    expect(bodiesTo(BB_CONTEXTS)).toHaveLength(1)
    expect(bodiesTo(BB_CREATE)[0]!.browserSettings.context).toEqual({ id: 'ctx-1', persist: true })
    expect(dbState.tables[SESSIONS]).toEqual([expect.objectContaining({
      user_id: 'user-1', widget_id: 'w-1', scope: 'platform', context_id: 'ctx-1', start_url: 'https://news.example.test/'
    })])

    netCalls.length = 0
    await remoteBrowser(event())
    expect(bodiesTo(BB_CONTEXTS)).toHaveLength(0)
    expect(bodiesTo(BB_CREATE)[0]!.browserSettings.context).toEqual({ id: 'ctx-1', persist: true })
  })

  it('keeps one account\'s widget memory out of another\'s', async () => {
    respond = browserbase()
    dbState.tables[SESSIONS] = [{ user_id: 'someone-else', widget_id: 'w-1', scope: 'platform', context_id: 'their-ctx', start_url: 'https://news.example.test/', last_url: null }]
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await remoteBrowser(event())
    expect(bodiesTo(BB_CREATE)[0]!.browserSettings.context.id).not.toBe('their-ctx')
  })

  it('remembers the page a widget was on when it closed, and reopens there', async () => {
    respond = browserbase({ page: 'https://news.example.test/article/42' })
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await remoteBrowser(event())

    h3State.body = { sessionId: 'bb-session-1', widgetId: 'w-1' }
    await expect(release(event())).resolves.toEqual({ released: true })
    expect(dbState.tables[SESSIONS]![0]).toMatchObject({ last_url: 'https://news.example.test/article/42' })

    netCalls.length = 0
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await expect(remoteBrowser(event())).resolves.toMatchObject({ url: 'https://news.example.test/', resumed: true })
    expect(navigations()).toEqual(['https://news.example.test/article/42'])
  })

  it('starts fresh — logins kept, last page dropped — when the widget is pointed somewhere new', async () => {
    respond = browserbase()
    dbState.tables[SESSIONS] = [{ user_id: 'user-1', widget_id: 'w-1', scope: 'platform', context_id: 'ctx-9', start_url: 'https://news.example.test/', last_url: 'https://news.example.test/article/42' }]
    h3State.body = { url: 'https://other.example.test/', widgetId: 'w-1' }
    const res = await remoteBrowser(event())
    expect(res).not.toHaveProperty('resumed')
    expect(navigations()).toEqual(['https://other.example.test/'])
    expect(dbState.tables[SESSIONS]![0]).toMatchObject({ context_id: 'ctx-9', start_url: 'https://other.example.test/', last_url: null })
  })

  it('never remembers a page the URL gate would refuse', async () => {
    respond = browserbase({ page: 'https://192.168.1.1/admin' })
    dbState.tables[SESSIONS] = [{ user_id: 'user-1', widget_id: 'w-1', scope: 'platform', context_id: 'ctx-1', start_url: 'https://news.example.test/', last_url: null }]
    h3State.body = { sessionId: 'bb-session-1', widgetId: 'w-1' }
    await release(event())
    expect(dbState.tables[SESSIONS]![0]!.last_url).toBeNull()
  })

  it('remembers a site that only let the cloud browser in through the proxy — for every account', async () => {
    respond = browserbase({ probe: (n) => n === 1 ? { status: 403, title: 'Access Denied', text: '', textLength: 0 } : undefined })
    h3State.body = { url: 'https://shop.example.test/', widgetId: 'w-1' }
    await expect(remoteBrowser(event())).resolves.toMatchObject({ proxied: true })
    expect(dbState.tables[SITES]).toEqual([expect.objectContaining({ host: 'shop.example.test', needs_proxy: true })])

    // Someone else's widget on the same site starts on the proxy, with no wasted try.
    netCalls.length = 0
    authState.user = { sub: 'user-2' }
    h3State.body = { url: 'https://shop.example.test/cart', widgetId: 'w-7' }
    await remoteBrowser(event())
    const created = bodiesTo(BB_CREATE)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ proxies: true })
  })

  it('makes a new context when Browserbase no longer has the remembered one', async () => {
    respond = browserbase({ create: (n) => n === 1 ? json({ message: 'Context not found' }, 404) : null })
    dbState.tables[SESSIONS] = [{ user_id: 'user-1', widget_id: 'w-1', scope: 'platform', context_id: 'ctx-gone', start_url: 'https://news.example.test/', last_url: null }]
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await expect(remoteBrowser(event())).resolves.toMatchObject({ sessionId: 'bb-session-1' })
    expect(dbState.tables[SESSIONS]![0]).toMatchObject({ context_id: 'ctx-1' })
  })

  it('keeps contexts made with the caller\'s own key apart from the platform\'s', async () => {
    respond = browserbase()
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1', browserbase: { apiKey: 'caller-key' } }
    await remoteBrowser(event())
    expect(dbState.tables[SESSIONS]![0]).toMatchObject({ scope: 'own' })
    expect(JSON.stringify(dbState.tables[SESSIONS])).not.toContain('caller-key')
  })

  it('opens a plain, forgetful session for a request with no widget, or one whose id is not an id', async () => {
    respond = browserbase()
    for (const widgetId of [undefined, '', '../../etc', 'x'.repeat(200), 42]) {
      netCalls.length = 0
      h3State.body = { url: 'https://news.example.test/', widgetId }
      await expect(remoteBrowser(event()), String(widgetId)).resolves.toMatchObject({ provider: 'browserbase' })
      expect(bodiesTo(BB_CONTEXTS), String(widgetId)).toHaveLength(0)
    }
    expect(dbState.tables[SESSIONS] ?? []).toEqual([])
  })

  it('still opens the browser when the memory tables do not exist yet', async () => {
    dbState.missing = true
    respond = browserbase()
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await expect(remoteBrowser(event())).resolves.toMatchObject({ sessionId: 'bb-session-1' })
    h3State.body = { sessionId: 'bb-session-1', widgetId: 'w-1' }
    await expect(release(event())).resolves.toEqual({ released: true })
  })

  it('reads no memory and makes no context for a caller the plan gate refuses', async () => {
    tierState.tier = 'free'
    respond = browserbase()
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1' }
    await expect(remoteBrowser(event())).rejects.toMatchObject({ statusCode: 402 })
    expect(netCalls).toHaveLength(0)
    expect(dbState.tables[SESSIONS] ?? []).toEqual([])
  })

  // ---- tabs: a link's new tab is a widget of its own, on the same browser ----

  const LIVE = 'sess-live-0001'
  /** A running session of user-1's with two tabs, in front of the ordinary fake. */
  const liveSession = (opts: { status?: string, owner?: string } = {}): Respond => async (url, init) => {
    if (url.endsWith(`/sessions/${LIVE}`)) {
      if (init?.method !== 'GET') return json({ id: LIVE })
      return json({ status: opts.status ?? 'RUNNING', expiresAt: '2026-11-18T20:00:00Z', userMetadata: { nexowOwner: opts.owner ?? 'user-1' } })
    }
    if (url.endsWith(`/sessions/${LIVE}/debug`)) {
      return json({ pages: [
        { id: 'PAGE1', url: 'https://news.example.test/', title: 'News', debuggerFullscreenUrl: 'https://www.browserbase.com/devtools/p1' },
        { id: 'PAGE2', url: 'https://news.example.test/story', title: 'Story', debuggerFullscreenUrl: 'https://www.browserbase.com/devtools/p2' }
      ] })
    }
    return browserbase()(url, init)
  }

  it('shows a link\'s new tab in its own widget, on the running browser, with the opener\'s sign-ins', async () => {
    dbState.tables[SESSIONS] = [{ user_id: 'user-1', widget_id: 'w-root', scope: 'platform', context_id: 'ctx-root', start_url: 'https://news.example.test/' }]
    respond = liveSession()
    h3State.body = { url: 'https://news.example.test/story', widgetId: 'w-tab', parentWidgetId: 'w-root', join: { sessionId: LIVE, pageId: 'PAGE2' } }

    const res = await remoteBrowser(event()) as Record<string, unknown>
    expect(res).toMatchObject({ sessionId: LIVE, pageId: 'PAGE2' })
    expect(String(res.viewerUrl)).toContain('/devtools/p2')
    expect(String(res.viewerUrl)).toContain('navbar=false')
    // No second browser…
    expect(netCalls.filter((c) => c.url === BB_CREATE)).toHaveLength(0)
    // …and next time, alone, it opens in the opener's context: the same sign-ins.
    expect(dbState.tables[SESSIONS]).toContainEqual(expect.objectContaining({ widget_id: 'w-tab', context_id: 'ctx-root' }))
  })

  it('opens a browser of its own when the one it was to join has ended', async () => {
    respond = liveSession({ status: 'COMPLETED' })
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1', join: { sessionId: LIVE, pageId: 'PAGE1' } }
    await expect(remoteBrowser(event())).resolves.toMatchObject({ sessionId: 'bb-session-1' })
    expect(netCalls.filter((c) => c.url === BB_CREATE)).toHaveLength(1)
  })

  it('never joins someone else\'s browser', async () => {
    respond = liveSession({ owner: 'someone-else' })
    h3State.body = { url: 'https://news.example.test/', widgetId: 'w-1', join: { sessionId: LIVE, pageId: 'PAGE1' } }
    await expect(remoteBrowser(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(netCalls.filter((c) => c.url === BB_CREATE)).toHaveLength(0)
  })

  it('lists the tabs of the caller\'s own browser only, checking the owner once', async () => {
    respond = liveSession({ owner: 'someone-else' })
    h3State.body = { sessionId: LIVE }
    await expect(pagesRoute(event())).rejects.toMatchObject({ statusCode: 403 })

    respond = liveSession()
    const res = await pagesRoute(event()) as { pages: Array<Record<string, unknown>> }
    expect(res.pages.map((p) => [p.id, p.url, p.title])).toEqual([
      ['PAGE1', 'https://news.example.test/', 'News'],
      ['PAGE2', 'https://news.example.test/story', 'Story']
    ])
    netCalls.length = 0
    await pagesRoute(event())
    // Polled every few seconds: the ownership answer is remembered.
    expect(netCalls.map((c) => c.url)).toEqual([`https://api.browserbase.com/v1/sessions/${LIVE}/debug`])
  })

  it('notes every widget\'s own tab when the browser they shared is handed back', async () => {
    dbState.tables[SESSIONS] = [
      { user_id: 'user-1', widget_id: 'w-root', scope: 'platform', context_id: 'ctx-root', start_url: 'https://news.example.test/' },
      { user_id: 'user-1', widget_id: 'w-tab', scope: 'platform', context_id: 'ctx-root', start_url: 'https://news.example.test/story' }
    ]
    respond = liveSession()
    h3State.body = { sessionId: LIVE, pages: [{ widgetId: 'w-root', pageId: 'PAGE1' }, { widgetId: 'w-tab', pageId: 'PAGE2' }] }
    await expect(release(event())).resolves.toEqual({ released: true })
    const last = Object.fromEntries(dbState.tables[SESSIONS]!.map((r) => [r.widget_id, r.last_url]))
    expect(last).toEqual({ 'w-root': 'https://news.example.test/', 'w-tab': 'https://news.example.test/story' })
  })
})

// ---- the web-session history ----------------------------------------------------------
//
// What the "Insert website" form lists, reopens and forgets. The one rule that must never
// bend: a context id (a key to someone's signed-in sessions) never leaves the server.

describe('POST /api/embeds/web/sessions', () => {
  const SESSIONS = 'web_browser_sessions'
  const CTX_DELETE = (id: string) => `https://api.browserbase.com/v1/contexts/${id}`

  const row = (widgetId: string, contextId: string, extra: Record<string, unknown> = {}) => ({
    user_id: 'user-1',
    widget_id: widgetId,
    scope: 'platform',
    context_id: contextId,
    start_url: `https://${widgetId}.example.test/`,
    last_url: null,
    last_title: null,
    created_at: '2026-11-18T10:00:00Z',
    updated_at: '2026-11-18T10:00:00Z',
    ...extra
  })

  beforeEach(() => {
    dbState.enabled = true
    cfgState.runtimeConfig = { browserbaseApiKey: 'operator-key' }
    respond = async () => new Response(null, { status: 204 })
  })

  it('lists the caller\'s browsers with their last page and title — never a context id', async () => {
    dbState.tables[SESSIONS] = [
      row('w-1', 'ctx-secret-1111', { last_url: 'https://w-1.example.test/inbox', last_title: 'Inbox' }),
      { ...row('w-2', 'ctx-secret-2222'), user_id: 'someone-else' }
    ]
    h3State.body = { op: 'list' }
    const res = await sessions(event()) as { sessions: unknown[] }
    expect(res.sessions).toEqual([expect.objectContaining({
      widgetId: 'w-1', startUrl: 'https://w-1.example.test/', lastUrl: 'https://w-1.example.test/inbox', title: 'Inbox'
    })])
    expect(JSON.stringify(res)).not.toContain('ctx-secret')
  })

  it('hands a browser to another widget, but never over one that has its own', async () => {
    dbState.tables[SESSIONS] = [row('w-old', 'ctx-old-1111'), row('w-taken', 'ctx-taken-1111')]

    h3State.body = { op: 'reopen', from: 'w-old', to: 'w-taken' }
    await expect(sessions(event())).resolves.toEqual({ moved: false })
    h3State.body = { op: 'reopen', from: 'w-old', to: 'w-new' }
    await expect(sessions(event())).resolves.toEqual({ moved: true })

    const byWidget = Object.fromEntries(dbState.tables[SESSIONS]!.map((r) => [r.widget_id, r.context_id]))
    expect(byWidget).toEqual({ 'w-new': 'ctx-old-1111', 'w-taken': 'ctx-taken-1111' })
  })

  it('forgets an entry, deleting its sign-ins only once nothing else runs in them', async () => {
    dbState.tables[SESSIONS] = [row('w-1', 'ctx-shared-1111'), row('w-2', 'ctx-shared-1111'), row('w-3', 'ctx-alone-1111')]

    h3State.body = { op: 'forget', widgetId: 'w-1' }
    await expect(sessions(event())).resolves.toEqual({ forgotten: true })
    // w-2 (a tab opened from w-1) still runs in that context.
    expect(netCalls).toHaveLength(0)

    h3State.body = { op: 'forget', widgetId: 'w-2' }
    await sessions(event())
    h3State.body = { op: 'forget', widgetId: 'w-3' }
    await sessions(event())
    expect(netCalls.map((c) => [c.init?.method, c.url])).toEqual([
      ['DELETE', CTX_DELETE('ctx-shared-1111')],
      ['DELETE', CTX_DELETE('ctx-alone-1111')]
    ])
    expect(dbState.tables[SESSIONS]).toEqual([])
  })

  it('needs a sign-in, and a real widget id', async () => {
    authState.user = null
    h3State.body = { op: 'list' }
    await expect(sessions(event())).rejects.toMatchObject({ statusCode: 401 })

    authState.user = { sub: 'user-1' }
    h3State.body = { op: 'forget', widgetId: '../../contexts/x' }
    await expect(sessions(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('remembers the title of the page a widget was on when it closed', async () => {
    dbState.tables[SESSIONS] = [row('w-1', 'ctx-1-11111111')]
    respond = async (url, init) => new Response(JSON.stringify(
      url.endsWith('/debug')
        ? { pages: [{ url: 'https://w-1.example.test/inbox', title: 'Inbox (3)' }] }
        : init?.method === 'GET' ? { status: 'RUNNING', userMetadata: { nexowOwner: 'user-1' } } : {}
    ), { status: 200 })
    h3State.body = { sessionId: 'bb-session-1', widgetId: 'w-1' }
    await expect(release(event())).resolves.toEqual({ released: true })
    expect(dbState.tables[SESSIONS]![0]).toMatchObject({ last_url: 'https://w-1.example.test/inbox', last_title: 'Inbox (3)' })
  })
})
