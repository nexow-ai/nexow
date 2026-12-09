#!/usr/bin/env node
/**
 * SMOKE — do the examples actually work?
 *
 *   bun run dev                                  # in another terminal
 *   bun run starter:smoke                        # exits non-zero on any issue
 *   bun run starter:smoke --slug weather-forecast --settle 20000
 *   bun run starter:smoke --library              # also the template library (starter/templates)
 *   bun run starter:smoke --covers               # and write each one's cover.jpg
 *   bun run starter:smoke --capture bridge.jsonl # and record every bridge message
 *
 * --capture writes one JSON line per postMessage crossing the bridge, in the format of
 * shared/widget-contract/fixtures/messages.jsonl ({dir, slug, msg}): `in` is REAL
 * sandbox traffic, `out` is this harness's host side. The Qt desktop app's contract tests
 * (desktop/crates/contract, removed in desktop 0.2.0) validated such a file against the
 * wire schema. Binary values become {"$binary": <bytes>} and strings are
 * clipped to 300 characters, which keeps each message's shape and drops the bulk.
 *
 * Widget code is model-authored, and the failures that matter are invisible to a
 * reviewer reading it: a module that throws on boot, an animation loop that re-arms
 * twice a frame (which takes the WHOLE page to "Page Unresponsive" for every reader who
 * scrolls past it), a widget whose empty-data branch draws nothing at all. All three
 * show up within seconds of RUNNING the code, which is the only way to see them.
 *
 * HOW IT RUNS THEM. It mounts each widget in the REAL sandbox — `sandboxSrcdoc()` from
 * `app/widgets/sandbox.ts`, imported live from the dev server, so the frame is byte-for-
 * byte the one the app uses, CSP included — and plays the host side of the bridge:
 * `init` down, logs and `capture:result` back up, `ctx.data.http` proxied through the
 * app's own `/api/connections/http` (which is why this needs the dev server and not just
 * a browser). The logs and the capture then go to `smokeVerdict()`, the same pure
 * verdict function the app's publish-time check uses.
 *
 * ONE REFINEMENT over what the app does. `smokeVerdict` reads "no capture" as a blank
 * render, which is right when the widget never became capturable. But a widget CAN come
 * back with a capture ERROR — html-to-image rejects when it cannot inline one of a
 * page's remote images, and a reading widget with twenty Wikipedia thumbnails hits that
 * while rendering perfectly. That is a rasterization failure, not a blank tile, so it is
 * reported as a warning rather than counted as a failure.
 *
 * Deliberately NOT through the app's canvas: that is auth-walled, and a smoke run should
 * not depend on having a session, a seeded workspace, or the boot state cooperating. The
 * widget and its bridge are the thing under test.
 *
 * WHAT IT NEEDS. A running dev server, Chrome, and puppeteer-core. The repo has no
 * browser driver on purpose (nothing else needs one), so install it where you like:
 *
 *   bun add -d puppeteer-core
 *   PUPPETEER_CORE=/abs/path/to/puppeteer-core.js bun run starter:smoke
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { smokeVerdict, type SmokeVerdict } from '../../app/widgets/smokeTest'
import { COVER_FILE, librarySlugs, PACK_DIR, presentSlugs, readWidget, widgetDir } from './lib/pack'

const args = process.argv.slice(2)
const headed = args.includes('--headed')
/** Smoke the template library (starter/templates) as well as the pack. */
const library = args.includes('--library')
/**
 * Also write each widget's marketplace cover (`cover.jpg` in its folder): the widget
 * running in the light theme, screenshotted by the browser at COVER_SIZE CSS px once it
 * has settled. A real screenshot rather than the sandbox's html-to-image capture, which
 * cannot rasterize a canvas-heavy widget or one with remote images reliably.
 */
const covers = args.includes('--covers')
const COVER_SIZE = 390
const ROOT = resolve(PACK_DIR, '..')
const OUT_DIR = resolve(PACK_DIR, '.smoke')

function arg(name: string, fallback: string): string {
  const i = args.indexOf(name)
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback
}

const URL = arg('--url', 'http://localhost:3000')
const SETTLE_MS = Number(arg('--settle', '12000'))
const CHROME = arg('--chrome', process.env.CHROME_PATH || '/usr/bin/google-chrome')
/** Where --capture writes the bridge traffic, or '' when it is off. */
const CAPTURE = arg('--capture', '') ? resolve(process.cwd(), arg('--capture', '')) : ''

/** One recorded bridge message (see --capture). */
interface Traffic {
  dir: 'in' | 'out'
  msg: unknown
}

/** The captureError value that means the widget never answered at all — as opposed to
 *  answering that it could not rasterize itself. */
const NO_CAPTURE = 'no capture:result within 30s'

interface Observed {
  logs: { level: string; message: string; at: number }[]
  captured: boolean
  screenshot: string | null
  error?: string
  /** Why the widget never rasterized, when it didn't — a blank-render verdict with no
   *  reason is the least actionable thing this could report. */
  captureError?: string
  /** Every bridge message, when --capture is on. */
  traffic?: Traffic[]
}

/**
 * The host half of the bridge, in the page.
 *
 * Only what a widget can legitimately reach without an account: public HTTP through the
 * app's proxy, the map's tile template, THE KEYLESS VENUE ADAPTERS (see below),
 * persisted state and durable store as in-memory stubs. Everything else answers with an
 * error, which is exactly what the widget would get from an account with no connections
 * — the condition the pack is built for.
 */
async function runInPage(input: {
  sandboxUrl: string
  providersUrl: string
  moduleGraphUrl: string
  code: string
  settleMs: number
  /** Render visible at this square size in the light theme and hold for a screenshot. */
  coverSize: number
  /** Record every bridge message (--capture). */
  record: boolean
}): Promise<Observed> {
  // Everything below runs IN THE BROWSER: puppeteer serializes this function to source
  // and evaluates it there, so it may only touch browser globals and `input`.
  const { sandboxUrl, providersUrl, moduleGraphUrl, code, settleMs, coverSize, record } = input
  const traffic: Traffic[] = []
  /** A JSON-safe copy of a bridge message: binary -> {$binary: bytes}, long strings clipped. */
  const keep = (dir: Traffic['dir'], msg: unknown) => {
    if (!record || traffic.length >= 2000) return
    const json = JSON.stringify(msg, (_k, v: unknown) => {
      if (v instanceof ArrayBuffer) return { $binary: v.byteLength }
      if (ArrayBuffer.isView(v)) return { $binary: v.byteLength }
      if (typeof Blob !== 'undefined' && v instanceof Blob) return { $binary: v.size }
      if (typeof v === 'string' && v.length > 300) return `${v.slice(0, 300)}…`
      return v
    })
    if (json !== undefined) traffic.push({ dir, msg: JSON.parse(json) })
  }
  // Built through `new Function` rather than written as a literal `import()`: this
  // module is transpiled by jiti, which rewrites a literal dynamic import into its own
  // helper — and that helper does not exist in the browser this function is shipped to.
  const load = new Function('u', 'return import(/* @vite-ignore */ u)') as (u: string) => Promise<any>
  const mod = await load(sandboxUrl)

  // LINKING HAPPENS ON THE HOST, so the harness has to do it too. The sandbox boots
  // from an `entryUrl` (a data: URL) plus, for a multi-file widget, an import map —
  // never from a code string — so posting `code` alone leaves it importing `undefined`
  // and every widget "fails" identically. Calling the host's own linker rather than
  // hand-rolling a data: URL here is what keeps this honest the next time the module
  // graph changes shape.
  const graph = await load(moduleGraphUrl)
  const linkResult = graph.linkWidgetFiles([{ path: 'index.js', code }], 'widget')
  if (!linkResult?.ok) {
    return { logs: [], captured: false, screenshot: null, error: `link failed: ${linkResult?.error ?? 'unknown'}` }
  }
  const linked = linkResult.linked as { entryUrl: string; imports?: Record<string, string> }

  // THE KEYLESS ADAPTERS, imported live from the dev server exactly like the sandbox.
  //
  // A brand-new account really does read Kraken, Deribit, Hacker News, Hyperliquid and
  // the rest with nothing connected: `isVenueConnected()` is true for any venue whose
  // provider has `requiresKey === false`, and those adapters take `conn: null` and
  // ignore it. A harness that answered "Not connected" for them would report an error
  // state the app never shows — and would have failed most of the pack. Running the
  // real adapter is also the only way to keep this honest as the adapters change; the
  // alternative (re-implementing each venue's REST call here, as the binance branch
  // used to) drifts the moment a venue does.
  let PROVIDERS: Record<string, any> = {}
  let adapterError = ''
  try {
    PROVIDERS = (await load(providersUrl))?.PROVIDERS ?? {}
  } catch (err) {
    adapterError = String((err as { message?: string })?.message ?? err)
  }
  /** The adapter for a venue a widget may use with NOTHING connected, or null. */
  const keyless = (id: unknown): any => {
    const p = PROVIDERS[String(id ?? '').trim() || 'binance']
    return p && p.requiresKey === false ? p : null
  }
  // The adapters reach their proxies through Nuxt's `$fetch` global. This page loaded
  // the app, so it normally exists — but the harness must not depend on the app's boot
  // having got that far, so back it with an ofetch-shaped shim.
  // `.raw` too: some adapters read the status code (LMAX tells a closed session, a 204,
  // from a parse miss that way), and a shim without it failed every such widget here
  // with "$fetch.raw is not a function" while the widget ran fine in the app.
  type FetchShim = ((url: string, opts?: any) => Promise<unknown>) & { raw?: (url: string, opts?: any) => Promise<unknown> }
  const w = window as unknown as { $fetch?: FetchShim }
  if (typeof w.$fetch !== 'function' || typeof w.$fetch.raw !== 'function') {
    const raw = async (url: string, opts: any = {}) => {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: { ...(opts.body == null ? {} : { 'content-type': 'application/json' }), ...(opts.headers ?? {}) },
        body: opts.body == null ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)
      })
      const text = await res.text()
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`), { status: res.status })
      let data: unknown = text
      try {
        data = text ? JSON.parse(text) : undefined
      } catch {
        // Not JSON: keep the text.
      }
      return { status: res.status, headers: res.headers, _data: data }
    }
    const shim: FetchShim = async (url, opts) => ((await raw(url, opts)) as { _data: unknown })._data
    shim.raw = raw
    w.$fetch = shim
  }

  const iframe = document.createElement('iframe')
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.style.cssText = coverSize
    ? `position:fixed;left:0;top:0;width:${coverSize}px;height:${coverSize}px;border:0;z-index:2147483647;background:#ffffff`
    : 'position:fixed;left:0;top:0;width:960px;height:640px;opacity:0;pointer-events:none;border:0;z-index:-1'
  iframe.srcdoc = mod.sandboxSrcdoc()
  const logs: { level: string; message: string; at: number }[] = []
  const store = new Map<string, unknown>()
  /** Live subscriptions, so they can be torn down with the frame. */
  const subs = new Map<number, () => void>()
  let ready = false
  let capture: any = null

  const post = (msg: Record<string, unknown>) => {
    keep('out', { __nexow: true, ...msg })
    return iframe.contentWindow && iframe.contentWindow.postMessage({ __nexow: true, ...msg }, '*')
  }

  const onMessage = async (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow) return
    const m = e.data as any
    if (!m || m.__nexow !== true) return
    keep('in', m)
    if (m.type === 'ready') { ready = true; return }
    if (m.type === 'log' || m.type === 'error') {
      if (logs.length < 400) {
        logs.push({
          level: m.type === 'error' ? 'error' : String(m.level || 'log'),
          message: String(m.message == null ? '' : m.message),
          at: Date.now()
        })
      }
      return
    }
    if (m.type === 'capture:result') { capture = m; return }
    if (m.type === 'state:set') return
    if (m.type === 'store:request') {
      const key = m.key
      let result = null
      if (m.method === 'put') { store.set(key, m.value); result = true }
      else if (m.method === 'get') result = store.has(key) ? store.get(key) : null
      else if (m.method === 'list') result = [...store].map(([k, value]) => ({ key: k, value, updatedAt: Date.now() }))
      else if (m.method === 'delete') { store.delete(key); result = true }
      post({ type: 'store:response', reqId: m.reqId, result })
      return
    }
    if (m.type === 'data:request') {
      const p = m.params || {}
      try {
        if (m.method === 'http') {
          // Through the app's own proxy, exactly like the real bridge: the sandbox
          // has no network of its own and CORS would block a direct call anyway.
          const res = await fetch('/api/connections/http', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(p)
          })
          post({ type: 'data:response', reqId: m.reqId, result: await res.json() })
          return
        }
        if (m.method === 'mapGeocode' || m.method === 'mapReverseGeocode') {
          const q = new URLSearchParams(m.method === 'mapGeocode'
            ? { q: String(p.query ?? '') }
            : { lat: String(p.lat ?? ''), lng: String(p.lng ?? '') })
          const res = await fetch('/api/maps/geocode?' + q.toString())
          post({ type: 'data:response', reqId: m.reqId, result: res.ok ? await res.json() : [] })
          return
        }
        // A KEYLESS venue: run the app's own adapter with a null connection, which is
        // literally what the widget bridge does for one. Candles, social feeds and the
        // venue's own typed reads all arrive through here.
        const venue = keyless(p.provider)
        if (venue && m.method === 'history' && venue.fetchHistory) {
          post({ type: 'data:response', reqId: m.reqId, result: await venue.fetchHistory(p, null) })
          return
        }
        if (venue && m.method === 'feed' && venue.fetchFeed) {
          post({ type: 'data:response', reqId: m.reqId, result: await venue.fetchFeed(p, null) })
          return
        }
        // Anything KEYED: no account, so no data. This is the real answer for a fresh
        // user, and a widget that cannot survive it is not a good example.
        post({
          type: 'data:response',
          reqId: m.reqId,
          error: adapterError ? `Adapters unavailable: ${adapterError}` : 'Not connected'
        })
      } catch (err) {
        post({ type: 'data:response', reqId: m.reqId, error: String((err as Error)?.message ?? err) })
      }
      return
    }
    // Live candles. A subscription has no reqId to reject, so an unresolvable one has
    // to come back as a subId-keyed error tick or the widget waits forever — which is
    // what this harness used to do to every streaming widget by ignoring the message.
    if (m.type === 'data:subscribe') {
      const p = m.params || {}
      const venue = keyless(p.provider)
      if (!venue?.subscribe) {
        post({ type: 'data:tick', subId: m.subId, error: adapterError || 'Not connected' })
        return
      }
      try {
        const unsub = venue.subscribe(
          p,
          null,
          (candle: unknown) => post({ type: 'data:tick', subId: m.subId, candle }),
          (message: unknown) => post({ type: 'data:tick', subId: m.subId, error: String(message) })
        )
        subs.set(m.subId, typeof unsub === 'function' ? unsub : () => {})
      } catch (err) {
        post({ type: 'data:tick', subId: m.subId, error: String((err as { message?: string })?.message ?? err) })
      }
      return
    }
    if (m.type === 'data:unsubscribe') {
      subs.get(m.subId)?.()
      subs.delete(m.subId)
      return
    }
    // usage / room / wallet / embed: refuse politely rather than hang the widget.
    if (m.reqId && typeof m.type === 'string' && m.type.endsWith(':request')) {
      post({ type: m.type.replace(':request', ':response'), reqId: m.reqId, error: 'Unavailable' })
    }
  }

  window.addEventListener('message', onMessage)
  document.body.appendChild(iframe)
  const started = Date.now()
  while (!ready && Date.now() - started < 15000) await new Promise((r) => setTimeout(r, 100))
  if (!ready) {
    iframe.remove(); window.removeEventListener('message', onMessage)
    return { logs, captured: false, screenshot: null, error: 'sandbox never became ready' }
  }

  post({
    type: 'init',
    mode: 'widget',
    entryUrl: linked.entryUrl,
    ...(linked.imports ? { imports: linked.imports } : {}),
    // The default palettes (app/widgets/theme.ts) — dark for a smoke run, light for a
    // cover. A widget reads ctx.theme.colors in its first line; handing it null is a
    // host bug, not a widget failure.
    theme: coverSize
      ? {
          dark: false,
          colors: {
            background: '#ffffff',
            text: '#171717',
            grid: '#e5e5e5',
            up: '#16a34a',
            down: '#dc2626',
            accent: '#2563eb'
          }
        }
      : {
          dark: true,
          colors: {
            background: '#0a0a0a',
            text: '#e5e5e5',
            grid: '#262626',
            up: '#22c55e',
            down: '#ef4444',
            accent: '#3b82f6'
          }
        },
    state: {},
    // Signed out, as a sessionless run is: the app sends a WidgetUser or null, and an
    // empty object here would reach the widget as a ctx.user the app never produces.
    user: null,
    appOrigin: window.location.origin
  })
  await new Promise((r) => setTimeout(r, settleMs))

  // An integer, like the app's own capture counter: the wire contract
  // (shared/widget-contract) types every reqId as one, and the sandbox echoes it back.
  const reqId = 1
  post({ type: 'capture:request', reqId, opts: { pixelRatio: 1 } })
  // Generous: the sandbox's capture inlines every image it is allowed to keep, and a
  // widget full of remote thumbnails legitimately takes a while. Too short a wait would
  // report a perfectly good widget as a blank render.
  const until = Date.now() + 30000
  while (!capture && Date.now() < until) await new Promise((r) => setTimeout(r, 150))

  // Close every stream the widget opened before the next one mounts — a leaked
  // WebSocket would keep ticking into a dead frame for the rest of the run.
  for (const stop of subs.values()) {
    try {
      stop()
    } catch {
      // A provider that throws on unsubscribe must not abort the run.
    }
  }
  subs.clear()
  // Cover mode leaves the frame on screen for the host's screenshot, which removes it.
  if (coverSize) (window as unknown as { __smokeFrame?: HTMLIFrameElement }).__smokeFrame = iframe
  else iframe.remove()
  window.removeEventListener('message', onMessage)
  return {
    logs,
    captured: !!(capture && capture.dataUrl && !capture.error),
    screenshot: (capture && capture.dataUrl) || null,
    ...(capture?.error ? { captureError: String(capture.error) } : {}),
    ...(!capture ? { captureError: 'no capture:result within 30s' } : {}),
    ...(record ? { traffic } : {})
  }
}

/** puppeteer-core from the repo, or from wherever PUPPETEER_CORE points — so this can
 *  run without adding a browser driver to everyone's install. */
async function loadPuppeteer() {
  for (const spec of ['puppeteer-core', process.env.PUPPETEER_CORE]) {
    if (!spec) continue
    try {
      return (await import(spec)).default
    } catch {
      // Try the next candidate.
    }
  }
  console.error('puppeteer-core not found. Either `bun add -d puppeteer-core`, or install it')
  console.error('anywhere and point PUPPETEER_CORE at its entry file.')
  process.exit(1)
}

async function main() {
  const only = arg('--slug', '')
  const slugs = [...presentSlugs(), ...(library ? librarySlugs() : [])].filter((s) => !only || s === only)
  if (!slugs.length) {
    console.error(only
      ? `No folder for ${only}. Build it with \`bun run starter:build --slug ${only}\`.`
      : 'starter/widgets is empty — nothing to smoke. Build the pack with `starter:build`.')
    process.exit(1)
  }

  const puppeteer = await loadPuppeteer()
  mkdirSync(OUT_DIR, { recursive: true })
  if (CAPTURE) writeFileSync(CAPTURE, '')

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: headed ? false : 'new',
    args: ['--no-sandbox', '--window-size=1600,1000'],
    defaultViewport: { width: 1600, height: 1000 }
  })

  try {
    const page = await browser.newPage()
    // Any page on the dev origin will do: this needs the module graph and the API
    // proxy, not the app's UI. networkidle never fires — the app holds live sockets.
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    // Vite serves any project file under /_nuxt/@fs/<abs path>.
    const sandboxUrl = `/_nuxt/@fs${resolve(ROOT, 'app/widgets/sandbox.ts')}`
    const providersUrl = `/_nuxt/@fs${resolve(ROOT, 'app/connections/providers/index.ts')}`
    const moduleGraphUrl = `/_nuxt/@fs${resolve(ROOT, 'app/widgets/moduleGraph.ts')}`

    const report: { slug: string; verdict: SmokeVerdict }[] = []
    let failures = 0

    for (const slug of slugs) {
      const widget = readWidget(slug)
      const code = widget.code.get(widget.template.activeVersionId)
        ?? [...widget.code.values()].pop()
        ?? ''
      process.stdout.write(`  ${slug} `)
      const args = { sandboxUrl, providersUrl, moduleGraphUrl, code, settleMs: SETTLE_MS, coverSize: covers ? COVER_SIZE : 0, record: !!CAPTURE }
      // "Execution context was destroyed" = the dev server full-reloaded the page
      // underneath us — an HMR update that could not hot-apply, a Vite dep
      // re-optimization, or simply someone editing the repo while this runs (writing a
      // widget folder does it, because starterPackFiles.ts globs this directory
      // eagerly). It says nothing about the widget, but it used to abort the whole run
      // and report that widget as broken. Reload and try again before believing it.
      let observed: Observed | null = null
      for (let attempt = 0; attempt < 3 && !observed; attempt++) {
        try {
          observed = (await page.evaluate(runInPage, args)) as Observed
          if (covers && !observed.error) {
            const jpeg = await page.screenshot({
              type: 'jpeg',
              quality: 82,
              clip: { x: 0, y: 0, width: COVER_SIZE, height: COVER_SIZE }
            })
            writeFileSync(resolve(widgetDir(slug), COVER_FILE), jpeg)
          }
          await page.evaluate(() => {
            const w = window as { __smokeFrame?: HTMLIFrameElement }
            w.__smokeFrame?.remove()
            w.__smokeFrame = undefined
          })
        } catch (err) {
          const message = String((err as { message?: string })?.message ?? err)
          const reloaded = /Execution context was destroyed|Target closed|detached Frame/i.test(message)
          if (!reloaded || attempt === 2) throw err
          process.stdout.write('(page reloaded, retrying) ')
          // Generous, and itself retried: the reload that just killed the context is
          // usually a Vite recompile, and the dev server can take a while to answer
          // again while it finishes. Failing here would blame the widget for it.
          for (let nav = 0; ; nav++) {
            try {
              await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 })
              break
            } catch (navErr) {
              if (nav === 2) throw navErr
            }
          }
        }
      }
      if (!observed) throw new Error(`${slug}: the page never stayed up long enough to run it`)
      if (CAPTURE && observed.traffic?.length) {
        appendFileSync(CAPTURE, observed.traffic.map((t) => `${JSON.stringify({ dir: t.dir, slug, msg: t.msg })}\n`).join(''))
      }

      // A capture that came back with an error PROVES the widget was alive enough to
      // try — the opposite of a blank render (see the header).
      const rasterFailed = !observed.captured && !!observed.captureError && observed.captureError !== NO_CAPTURE
      const verdict = observed.error
        ? { ok: false, issues: [{ code: 'boot-error' as const, detail: observed.error }] }
        : smokeVerdict(
            observed.logs.map((l) => ({
              level: l.level === 'error' || l.level === 'warn' ? l.level : ('log' as const),
              message: l.message,
              time: l.at
            })),
            observed.captured || rasterFailed
          )
      report.push({ slug, verdict })
      if (observed.screenshot) {
        writeFileSync(resolve(OUT_DIR, `${slug}.png`), Buffer.from(observed.screenshot.split(',')[1] ?? '', 'base64'))
      }
      if (verdict.ok) {
        console.log(rasterFailed ? `✓  (no thumbnail: ${observed.captureError})` : '✓')
      } else {
        failures++
        console.log('✗')
        for (const issue of verdict.issues) {
          const detail = issue.detail || (issue.code === 'blank-render' ? observed.captureError ?? '' : '')
          console.log(`      ${issue.code}${detail ? `: ${detail}` : ''}`)
        }
      }
    }

    writeFileSync(resolve(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
    console.log(`\n${report.length - failures}/${report.length} clean · report + screenshots in starter/.smoke`)
    if (failures) process.exit(1)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
