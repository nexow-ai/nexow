// @vitest-environment node
//
// End-to-end smoke suite: a real Chrome (system Chrome over the DevTools protocol, the same
// zero-dependency driver as the perf suite in test/perf/lib) walks the flows that make money or
// lose users if they silently break — sign-in, a widget build, plan checkout, a marketplace
// listing, a bug report — plus the public marketing endpoints over plain fetch.
//
//   bun run test:e2e                                         # E2E=1 vitest run test/e2e
//   E2E_URL=https://x.nexow.ai E2E_EMAIL=… E2E_PASSWORD=… bun run test:e2e
//   bun run test:e2e -t 'bug report'                         # one flow (each signs in on its own)
//
// Env:
//   E2E=1                 required — skipped otherwise, so `bun run test:ci` never needs a server/Chrome
//   E2E_URL               app origin (falls back to PERF_URL, then http://localhost:3000)
//   E2E_EMAIL/PASSWORD    a THROWAWAY account (falls back to PERF_EMAIL/PASSWORD). Without them every
//                         browser flow skips with a reason; the API flows still run.
//   E2E_BUILD=1           also run the widget build — it spends real AI credits on that account
//   E2E_MARKET_ID         a marketplace asset id; the listing flow skips without it
//   E2E_HEADED=1          show the browser (PERF_HEADED works too)
//   PERF_CHROME           Chrome/Chromium binary when it isn't at a standard path
//
// What it leaves behind (all tagged so it can be filtered out): one bug report titled
// "[e2e] smoke …", one contact message + one newsletter signup from e2e+smoke@example.com, and an
// unpaid Stripe Checkout session. The built widget is closed again at the end of its flow.

import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest'
import { launchChrome, Page, sleep, type Browser } from '../perf/lib/cdp'
import { BASE_URL, CREDS, clearOverlays, detectScope, loadApp, setInput, type LoadResult } from '../perf/lib/session'

const RUN = process.env.E2E === '1'
const BUILD = process.env.E2E_BUILD === '1'
const MARKET_ID = process.env.E2E_MARKET_ID || ''
const HEADED = process.env.E2E_HEADED === '1' || process.env.PERF_HEADED === '1'

/** Marker on everything this suite writes, so real inboxes/queues can filter it out. */
const MARKER = '[e2e] smoke'

const HEADER = `!!document.querySelector('header.chrome-header')`
const SPLASH_GONE = `(() => { const s = document.getElementById('nexow-splash'); return !s || getComputedStyle(s).opacity === '0' || getComputedStyle(s).display === 'none' })()`

/** Poll a Node-side condition (CDP event logs live here, not in the page). Null on timeout. */
async function until<T>(fn: () => T | null | undefined, timeoutMs: number): Promise<T | null> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const v = fn()
    if (v) return v
    await sleep(100)
  }
  return null
}

describe.skipIf(!RUN)('e2e smoke', () => {
  let browser: Browser | undefined
  let page: Page
  /** Main-frame navigations the page asked for or made (CDP Page + Network events). */
  const navs: string[] = []
  /** `/api/*` responses the page received. */
  const api: { url: string, status: number }[] = []
  let loaded: Promise<LoadResult> | undefined

  beforeAll(async () => {
    // No account → no browser flow can run; don't make the API-only run depend on Chrome.
    if (!CREDS) return
    browser = await launchChrome({ headless: !HEADED })
    page = await Page.open(browser)
    // Cookie consent gates the boot splash; it is not what this suite tests.
    await page.addInitScript(`try { if (!localStorage.getItem('nexow-cookie-consent')) localStorage.setItem('nexow-cookie-consent', '1') } catch {}`)
    // One page per browser, so session-scoped events need no sessionId filter (see Page.open).
    const { cdp } = browser
    cdp.on('Page.frameRequestedNavigation', p => navs.push(String(p.url)))
    cdp.on('Page.frameNavigated', (p) => { if (!p.frame?.parentId) navs.push(String(p.frame?.url)) })
    cdp.on('Network.requestWillBeSent', (p) => { if (p.type === 'Document') navs.push(String(p.request?.url)) })
    cdp.on('Network.responseReceived', (p) => {
      const url = String(p.response?.url ?? '')
      if (url.includes('/api/')) api.push({ url, status: Number(p.response?.status) })
    })
    await page.send('Network.enable')
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  }, 30_000)

  /** Sign in once, lazily — so any single flow can run alone with -t. */
  const signInOnce = () => (loaded ??= loadApp(page, { profile: false }))

  /** Skip (with the reason) unless a signed-in workspace is on screen. */
  async function needSession(ctx: TestContext) {
    if (!CREDS) ctx.skip('set E2E_EMAIL + E2E_PASSWORD (a throwaway account) to run the browser flows')
    const r = await signInOnce().catch(() => null)
    // 'profile' is what loadApp reports when the credential sign-in reached the workspace;
    // 'dev-bypass' would mean it fell back to the nuxt-dev wall bypass — not a sign-in.
    if (r?.auth !== 'profile') ctx.skip('sign-in through the wall failed — see the sign-in flow')
  }

  /** Navigate to an app URL and wait for a usable, overlay-free workspace. */
  async function openApp(path = '/') {
    await page.goto(BASE_URL + path)
    await page.waitFor(HEADER, 120_000, 'workspace header')
    await page.waitFor(SPLASH_GONE, 60_000, 'boot splash gone').catch(() => {})
    await clearOverlays(page)
    await detectScope(page)
  }

  /**
   * Click an element the way a user would (real pointer events at its centre). `expr` is a page
   * expression yielding the element. If something else sits on top of that point (a toast, a
   * tooltip), fall back to a DOM click rather than clicking the wrong thing.
   */
  async function clickEl(expr: string, label: string) {
    const r = await page.eval<{ x: number, y: number, hit: boolean } | null>(`(() => {
      const el = ${expr};
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height) return null;
      const x = b.left + b.width / 2, y = b.top + b.height / 2;
      const top = document.elementFromPoint(x, y);
      return { x, y, hit: !!top && (el === top || el.contains(top)) };
    })()`)
    if (!r) throw new Error(`nothing visible to click: ${label}`)
    if (r.hit) await page.click(r.x, r.y)
    else await page.eval(`(${expr})?.click()`)
  }

  /** The first rendered (non-hidden) match for a selector, as a page expression. */
  const visible = (selector: string) => `([...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length > 0) || null)`

  // ---------------------------------------------------------------------------------------
  it('signs in through the auth wall', async (ctx) => {
    if (!CREDS) ctx.skip('set E2E_EMAIL + E2E_PASSWORD (a throwaway account) to sign in')
    const r = await signInOnce()
    expect(r.auth, 'loadApp auth mode — "profile" means the credential sign-in reached the workspace').toBe('profile')
    expect(await page.eval<boolean>(HEADER)).toBe(true)
  }, 420_000)

  // ---------------------------------------------------------------------------------------
  it('builds a widget from a prompt, then closes it', async (ctx) => {
    if (!BUILD) ctx.skip('set E2E_BUILD=1 to run a real build (spends AI credits)')
    await needSession(ctx)
    await openApp('/')

    const ids = () => page.eval<string[]>(`[...document.querySelectorAll('[data-widget-id]')].map(e => e.getAttribute('data-widget-id'))`)
    const before = new Set(await ids())
    const addBtn = visible('[data-tour="toolbar-add-widget"]')
    if (await page.eval<boolean>(`!!${addBtn}`)) await clickEl(addBtn, 'toolbar add widget')
    else await page.key('n') // the toolbar slot can be switched off; `n` is the default add-widget shortcut

    let id: string | null = null
    const t0 = Date.now()
    while (!id && Date.now() - t0 < 30_000) {
      id = (await ids()).find(w => !before.has(w)) ?? null
      if (!id) await sleep(200)
    }
    expect(id, 'a new widget box after "Add widget"').toBeTruthy()
    const box = `[data-widget-id="${id}"]`

    try {
      const input = `${box} textarea.composer-input`
      await page.waitFor(`(() => { const t = document.querySelector(${JSON.stringify(input)}); return !!t && !t.disabled })()`, 60_000, 'prompt composer (disabled = AI gate: no credits / key)')
      expect(await setInput(page, input, 'Build it right away, no questions: a small digital clock showing the current local time.')).toBe(true)
      await page.key('Enter')
      // A build is several model turns + deploy; the sandbox iframe is the "it runs" signal.
      await page.waitFor(`!!document.querySelector(${JSON.stringify(`${box} iframe`)})`, 240_000, 'built widget sandbox iframe')
    } finally {
      // Don't pollute the account: close the box (desktop closes without a confirm).
      const closed = await page.eval<boolean>(`(() => { const b = document.querySelector(${JSON.stringify(`${box} button[aria-label="Close widget"]`)}); if (!b) return false; b.click(); return true })()`).catch(() => false)
      if (!closed) {
        // Header control hidden by the user's header settings: focus the box, use the shortcut.
        await clickEl(`document.querySelector(${JSON.stringify(box)})`, 'widget box').catch(() => {})
        await page.key('Backspace')
      }
      await page.waitFor(`!document.querySelector(${JSON.stringify(box)})`, 20_000, 'widget closed after the build flow')
    }
  }, 420_000)

  // ---------------------------------------------------------------------------------------
  it('plans: a paid plan hands off to Stripe Checkout', async (ctx) => {
    await needSession(ctx)
    await openApp('/?account=plans')
    await page.waitFor(`document.querySelectorAll('.plan-card button.plan-cta').length >= 3`, 60_000, 'plan cards')

    navs.length = 0
    api.length = 0
    // Cards render in plans.ts order: free · supporter · sponsor · partner (partner is a mailto).
    // Take the first PAID card whose CTA isn't the account's current (disabled) plan.
    await clickEl(`[...document.querySelectorAll('.plan-card')].slice(1, 3).map(c => c.querySelector('button.plan-cta')).find(b => b && !b.disabled) || null`, 'paid plan CTA')

    const outcome = await until(() => {
      if (navs.some(u => u.startsWith('https://checkout.stripe.com/'))) return 'stripe'
      const res = api.find(r => r.url.includes('/api/billing/checkout'))
      if (res && res.status >= 400) return `http ${res.status}`
      return null
    }, 60_000)

    // Leave Stripe before the next flow (a hosted checkout page is heavy and irrelevant here).
    await page.send('Page.stopLoading').catch(() => {})
    if (outcome === 'http 503') ctx.skip('/api/billing/checkout answered 503 — no Stripe key on this deploy (UI shows "coming soon")')
    expect(outcome, `checkout outcome · api: ${JSON.stringify(api.filter(r => r.url.includes('/billing/')))} · navs: ${JSON.stringify(navs.slice(-5))}`).toBe('stripe')
  }, 300_000)

  // ---------------------------------------------------------------------------------------
  it('marketplace: a listing deep link opens the listing page', async (ctx) => {
    if (!MARKET_ID) ctx.skip('set E2E_MARKET_ID=<asset id> to open a marketplace listing')
    await needSession(ctx)
    await openApp(`/?market=${encodeURIComponent(MARKET_ID)}`)
    await page.waitFor(`!!${visible('[aria-label="Copy link"]')}`, 60_000, 'listing page (its Copy link button)')
  }, 300_000)

  // ---------------------------------------------------------------------------------------
  it('bug report: the modal sends a report', async (ctx) => {
    await needSession(ctx)
    await openApp('/')
    api.length = 0

    // The modal (mounted once in app.vue) is driven by useReportBugModal's
    // useState('nexow-report-bug-open'). Flipping that state is what every entry point
    // (panel info menu, context-menu footers, Settings → About) does, and unlike right-clicking
    // an empty patch of canvas it works on any layout and in a production bundle.
    await page.eval(`(() => { document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$nuxt.payload.state['$snexow-report-bug-open'] = true })()`)
    await page.waitFor(`!!${visible('[role=dialog] textarea[name="description"]')}`, 20_000, 'report-a-bug modal')

    const stamp = new Date().toISOString()
    expect(await setInput(page, '[role=dialog] input[name="title"]', `${MARKER} ${stamp}`)).toBe(true)
    expect(await setInput(page, '[role=dialog] textarea[name="description"]', `${MARKER}: automated end-to-end check of the bug report flow (${stamp}). Safe to close.`)).toBe(true)
    await clickEl(`[...document.querySelectorAll('[role=dialog] button')].find(b => (b.textContent || '').trim() === 'Send report') || null`, 'Send report')

    try {
      await page.waitFor(`document.body.textContent.includes('Thanks — your report was sent')`, 30_000, 'report sent toast')
    } catch (e) {
      throw new Error(`${(e as Error).message} · api: ${JSON.stringify(api.filter(r => r.url.includes('/community/report')))}`)
    }
  }, 300_000)

  // ---------------------------------------------------------------------------------------
  // Same-origin style calls (no Origin header): marketingCors only adds CORS headers for the
  // allow-listed marketing origins and never rejects, so a bare server-side POST is valid.
  const postJson = (path: string, body: object) => fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })

  it('contact API accepts a message', async () => {
    const res = await postJson('/api/contact', {
      name: 'E2E Smoke',
      email: 'e2e+smoke@example.com',
      type: 'other',
      message: `${MARKER}: automated check of the contact endpoint. Please ignore.`
    })
    const text = await res.text()
    expect(res.ok, `POST /api/contact → ${res.status} ${text.slice(0, 200)}`).toBe(true)
    expect(JSON.parse(text)).toMatchObject({ ok: true })
  }, 60_000)

  it('newsletter API accepts a signup', async () => {
    const res = await postJson('/api/newsletter', { email: 'e2e+smoke@example.com', source: 'e2e' })
    const text = await res.text()
    expect(res.ok, `POST /api/newsletter → ${res.status} ${text.slice(0, 200)}`).toBe(true)
    expect(JSON.parse(text)).toMatchObject({ ok: true })
  }, 60_000)
})
