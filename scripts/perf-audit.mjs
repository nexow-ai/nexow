#!/usr/bin/env node
/**
 * PERFORMANCE AUDIT — record how the app actually loads, so "is it fast enough to
 * ship?" is a number instead of an opinion.
 *
 *   node scripts/perf-audit.mjs                        # http://localhost:3000
 *   node scripts/perf-audit.mjs --url http://localhost:3001 --label prod
 *   node scripts/perf-audit.mjs --runs 5 --throttle mid
 *   node scripts/perf-audit.mjs --compare .perf/dev.json .perf/prod.json
 *   node scripts/perf-audit.mjs --bundle .output/public         # what production ships
 *
 * MEASURING THE REAL APP, NOT THE SIGN-IN PAGE. The dashboard is behind an auth wall,
 * so a clean profile only ever measures the shell. The bundle still downloads and boots
 * there — bytes, requests and TBT are real — but nothing about hydrating an account or
 * mounting a canvas is. To measure that, sign in once into a profile the harness keeps:
 *
 *   node scripts/perf-audit.mjs --login --profile .perf/profile     # opens a window
 *   node scripts/perf-audit.mjs --profile .perf/profile --runs 5
 *
 * Every report says which of the two it measured (`phase: auth-wall | workspace`), so
 * the two can never be quietly compared with each other.
 *
 * WHY NOT LIGHTHOUSE. This route is a client-rendered SPA (`routeRules: {'/': {ssr:
 * false}}`), so the document is an empty shell and every paint-time metric is really
 * measuring "how long until the JS bundle has booted the app". Lighthouse reports that
 * as a poor LCP without saying which part of the boot cost it — while the app already
 * instruments its own boot chain (`[nexow] boot … migrate/hydrate/layout/mount`, see
 * app/sync/bootTrace.ts). This harness records BOTH: the browser's paint metrics and
 * the app's own breakdown, from the same load, so a regression can be attributed.
 *
 * NO DEPENDENCIES. It drives a system Chrome over the DevTools protocol using Node's
 * built-in WebSocket (Node >= 22). Adding puppeteer to devDependencies for a script
 * that runs occasionally is not worth the lockfile churn.
 *
 * EVERY RUN IS COLD: a fresh temp profile, cache disabled, no service worker. Repeat
 * runs are summarised by MEDIAN, because a single load on a dev machine is noise.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises'
import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'node:zlib'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---------------------------------------------------------------------------
// Thresholds. Core Web Vitals as published by web.dev; TBT from Lighthouse's
// scoring curve. Sources are printed in the report so the numbers can be checked
// rather than trusted.
// ---------------------------------------------------------------------------
// The Core Web Vitals are exactly three — LCP, INP, CLS — assessed at the 75th
// percentile of real loads. FCP, TTFB and TBT are supporting/lab metrics, kept here
// because they are what a local harness can actually measure. (FID is retired: INP
// replaced it as a stable vital in March 2024, and Chrome dropped FID support that
// September, so it is deliberately absent.)
function budgets(throttle) {
  // TBT's thresholds are split by form factor in Lighthouse: 200/600 for mobile,
  // 150/350 for desktop. An unthrottled run on a workstation is the desktop case;
  // anything throttled is standing in for a phone.
  const tbt = throttle === 'none' ? { good: 150, poor: 350 } : { good: 200, poor: 600 }
  return {
    ttfb: { good: 800, poor: 1800, unit: 'ms', label: 'TTFB' },
    fcp: { good: 1800, poor: 3000, unit: 'ms', label: 'FCP' },
    lcp: { good: 2500, poor: 4000, unit: 'ms', label: 'LCP' },
    cls: { good: 0.1, poor: 0.25, unit: '', label: 'CLS' },
    tbt: { ...tbt, unit: 'ms', label: 'TBT' },
    // Not a Core Web Vital — this app's own definition of "the user can use it",
    // taken from the boot trace it already prints.
    interactive: { good: 3000, poor: 6000, unit: 'ms', label: 'App ready' }
  }
}
const SOURCES = [
  'https://web.dev/articles/vitals',
  'https://developer.chrome.com/docs/lighthouse/performance/performance-scoring'
]

// A mid-tier phone, so the verdict is not "fast on the machine that built it".
const THROTTLE = {
  none: null,
  mid: { cpu: 4, down: (10 * 1024 * 1024) / 8, up: (3 * 1024 * 1024) / 8, latency: 40 },
  slow: { cpu: 6, down: (1.6 * 1024 * 1024) / 8, up: (750 * 1024) / 8, latency: 150 }
}

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/snap/bin/chromium']
  .find((p) => existsSync(p))


// ---------------------------------------------------------------------------
// What production actually ships.
//
// Measured off the build output rather than off a local preview server, because
// whether THIS machine happens to serve gzip says nothing about what Cloudflare
// will send. Compressed sizes are computed here, so the number holds regardless.
// ---------------------------------------------------------------------------
async function walk(dir) {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...await walk(p))
    else out.push(p)
  }
  return out
}

async function bundleReport(root) {
  const files = (await walk(root)).filter((f) => /\.(js|css)$/.test(f))
  if (!files.length) {
    console.error(`no .js/.css under ${root} — build first (npx nuxt build)`)
    process.exit(1)
  }
  const rows = []
  for (const f of files) {
    const buf = await readFile(f)
    const { size } = await stat(f)
    rows.push({
      file: f.slice(root.length + 1),
      raw: size,
      gzip: gzipSync(buf, { level: 9 }).length,
      brotli: brotliCompressSync(buf, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 }
      }).length
    })
  }
  rows.sort((a, b) => b.gzip - a.gzip)
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0)
  const kb = (n) => `${Math.round(n / 1024)} KB`

  const L = ['', `  BUILD OUTPUT  —  ${root}`, `  ${rows.length} js/css files`, '']
  L.push('  LARGEST BY COMPRESSED SIZE')
  L.push('     ' + 'file'.padEnd(42) + 'raw'.padStart(10) + 'gzip'.padStart(10) + 'brotli'.padStart(10))
  L.push('  ' + '─'.repeat(74))
  for (const r of rows.slice(0, 12)) {
    L.push(`     ${r.file.slice(-42).padEnd(42)}${kb(r.raw).padStart(10)}${kb(r.gzip).padStart(10)}${kb(r.brotli).padStart(10)}`)
  }
  L.push('  ' + '─'.repeat(74))
  L.push(`     ${'TOTAL'.padEnd(42)}${kb(sum('raw')).padStart(10)}${kb(sum('gzip')).padStart(10)}${kb(sum('brotli')).padStart(10)}`)
  L.push('')
  L.push('  The entry chunk is what a first visit must download, parse and execute')
  L.push('  before anything renders — on this route the document is an empty shell')
  L.push('  (ssr: false), so that cost IS the time to first paint.')
  L.push('')
  return { rows, total: { raw: sum('raw'), gzip: sum('gzip'), brotli: sum('brotli') }, text: L.join('\n') }
}

function parseArgs(argv) {
  const a = { url: 'http://localhost:3000', label: '', runs: 3, throttle: 'none', out: '.perf', compare: null, settle: 12000, profile: null, login: false, bundle: null, cache: false, sandbox: null }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--url') a.url = argv[++i]
    else if (k === '--label') a.label = argv[++i]
    else if (k === '--runs') a.runs = Number(argv[++i])
    else if (k === '--throttle') a.throttle = argv[++i]
    else if (k === '--out') a.out = argv[++i]
    else if (k === '--settle') a.settle = Number(argv[++i])
    else if (k === '--bundle') a.bundle = argv[++i]
    else if (k === '--profile') a.profile = argv[++i]
    else if (k === '--login') a.login = true
    else if (k === '--cache') a.cache = true
    else if (k === '--sandbox') a.sandbox = argv[++i]
    else if (k === '--compare') a.compare = argv.slice(i + 1)
  }
  a.label ||= new URL(a.url).port || 'run'
  return a
}

// ---------------------------------------------------------------------------
// A minimal CDP client: one WebSocket, id-matched replies, event listeners.
// ---------------------------------------------------------------------------
class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data)
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result)
        return
      }
      for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params, msg.sessionId)
    })
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`))
      }, 60_000)
    })
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, [])
    this.listeners.get(method).push(fn)
  }

  close() { try { this.ws.close() } catch { /* already gone */ } }
}

async function launchChrome(profileDir, { headless = true } = {}) {
  if (!CHROME) throw new Error('No Chrome/Chromium found at /usr/bin/google-chrome or /usr/bin/chromium')
  const child = spawn(CHROME, [
    ...(headless ? ['--headless=new'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--no-first-run',
    '--window-size=1440,900'
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  // Chrome prints the DevTools endpoint on stderr once it is listening.
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('Chrome did not report a DevTools endpoint')), 30_000)
    child.stderr.on('data', (d) => {
      buf += d
      const m = buf.match(/ws:\/\/[^\s]+/)
      if (m) { clearTimeout(timer); resolve(m[0]) }
    })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited (${code})`)) })
  })

  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', () => rej(new Error('Could not attach to Chrome')), { once: true })
  })
  return { child, cdp: new Cdp(ws) }
}

/** Read the metrics the page collected about itself. Runs after settle. */
const COLLECT = `(() => {
  const nav = performance.getEntriesByType('navigation')[0] || {}
  const res = performance.getEntriesByType('resource')
  const byType = {}
  let bytes = 0, encoded = 0
  for (const r of res) {
    const t = r.initiatorType || 'other'
    byType[t] = byType[t] || { count: 0, bytes: 0 }
    byType[t].count++
    byType[t].bytes += r.encodedBodySize || 0
    bytes += r.decodedBodySize || 0
    encoded += r.encodedBodySize || 0
  }
  const w = window.__perfAudit || {}
  const longTasks = w.longTasks || []
  // Total Blocking Time: every long task's time beyond 50ms, from first paint on.
  const fcp = w.fcp || 0
  const tbt = longTasks
    .filter((t) => t.start + t.duration > fcp)
    .reduce((a, t) => a + Math.max(0, t.duration - 50), 0)
  return {
    ttfb: Math.round(nav.responseStart || 0),
    domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0),
    load: Math.round(nav.loadEventEnd || 0),
    fcp: Math.round(fcp),
    lcp: Math.round(w.lcp || 0),
    cls: Number((w.cls || 0).toFixed(4)),
    tbt: Math.round(tbt),
    longTasks: longTasks.length,
    longestTask: Math.round(longTasks.reduce((a, t) => Math.max(a, t.duration), 0)),
    requests: res.length,
    transferredKb: Math.round(encoded / 1024),
    decodedKb: Math.round(bytes / 1024),
    byType: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, { count: v.count, kb: Math.round(v.bytes / 1024) }])),
    heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    bootTrace: w.bootTrace || null,
    appReady: w.appReady ? Math.round(w.appReady) : null,
    domNodes: document.getElementsByTagName('*').length
  }
})()`

/**
 * Installed before any page script. Observes the metrics that only exist as events
 * (they cannot be read retroactively), and captures the app's own boot line.
 */
const INSTRUMENT = `
window.__perfAudit = { longTasks: [], cls: 0, lcp: 0, fcp: 0, bootTrace: null, appReady: null };
try {
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) window.__perfAudit.longTasks.push({ start: e.startTime, duration: e.duration });
  }).observe({ type: 'longtask', buffered: true });
} catch {}
try {
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__perfAudit.fcp = e.startTime;
  }).observe({ type: 'paint', buffered: true });
} catch {}
try {
  new PerformanceObserver((l) => {
    const es = l.getEntries();
    window.__perfAudit.lcp = es[es.length - 1].startTime;
  }).observe({ type: 'largest-contentful-paint', buffered: true });
} catch {}
try {
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perfAudit.cls += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
} catch {}
// The app's own boot breakdown. bootTrace.ts prints one line per boot; it is the
// only thing that can say WHICH part of a slow start was slow.
(() => {
  const orig = console.info ? console.info.bind(console) : console.log.bind(console);
  console.info = (...a) => {
    const s = a.map(String).join(' ');
    if (s.includes('[nexow] boot') && !window.__perfAudit.bootTrace) {
      window.__perfAudit.bootTrace = s;
      window.__perfAudit.appReady = performance.now();
    }
    return orig(...a);
  };
})();
`

async function measureOnce(url, throttle, settleMs, profile, opts = {}) {
  // A throwaway profile unless one is supplied: a signed-in session is the only way to
  // get past the auth wall, and it has to persist between runs to be worth having.
  const profileDir = profile ?? await mkdtemp(join(tmpdir(), 'perf-audit-'))
  if (profile) await mkdir(profile, { recursive: true })
  const { child, cdp } = await launchChrome(profileDir)
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const S = (m, p) => cdp.send(m, p, sessionId)

    const consoleLines = []
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.sessionId && p.sessionId !== sessionId) return
      const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
      if (text) consoleLines.push(text)
    })

    await S('Page.enable')
    await S('Runtime.enable')
    await S('Network.enable')
    // --cache keeps the HTTP cache ON for the run: the sandbox-origin gain IS the shared
    // cache across widget frames, which a cache-disabled run cannot show. The profile is
    // still fresh per run unless --profile is given, so "cold" still means a cold cache.
    await S('Network.setCacheDisabled', { cacheDisabled: !opts.cache })
    // --sandbox 1|0 forces the sandbox origin on/off (the app's own localStorage override).
    const force = opts.sandbox === '1' || opts.sandbox === '0' ? `try{localStorage.setItem('nexow-sandbox-origin','${opts.sandbox}')}catch{};` : ''
    await S('Page.addScriptToEvaluateOnNewDocument', { source: force + INSTRUMENT })
    // Widget frames on the sandbox host are cross-site, so they are separate targets with
    // their own network session. Attach to them to count CDN library traffic across frames.
    const CDN = /^https:\/\/(esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdn\.skypack\.dev|ga\.jspm\.io|esm\.run|cdn\.esm\.sh|cdnjs\.cloudflare\.com)\//
    const cdn = { requests: 0, fromCache: 0 }
    cdp.on('Target.attachedToTarget', (p) => {
      cdp.send('Network.enable', {}, p.sessionId).catch(() => {})
      cdp.send('Network.setCacheDisabled', { cacheDisabled: !opts.cache }, p.sessionId).catch(() => {})
    })
    cdp.on('Network.responseReceived', (p) => {
      if (!CDN.test(p.response.url)) return
      cdn.requests++
      if (p.response.fromDiskCache || p.response.fromPrefetchCache) cdn.fromCache++
    })
    await S('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })

    const t = THROTTLE[throttle]
    if (t) {
      await S('Emulation.setCPUThrottlingRate', { rate: t.cpu })
      await S('Network.emulateNetworkConditions', {
        offline: false, latency: t.latency, downloadThroughput: t.down, uploadThroughput: t.up
      })
    }

    // What actually crossed the wire, headers included — resource timing reports
    // encodedBodySize, which misses them. Keyed by requestId and filtered to THIS
    // page's session, or redirects and other targets get counted twice.
    const wire = new Map()
    cdp.on('Network.loadingFinished', (p, sid) => {
      if (sid !== sessionId) return
      if (p.encodedDataLength) wire.set(p.requestId, p.encodedDataLength)
    })

    const started = Date.now()
    await S('Page.navigate', { url })
    await new Promise((r) => setTimeout(r, settleMs))

    const { result } = await S('Runtime.evaluate', { expression: COLLECT, returnByValue: true, awaitPromise: false })
    const metrics = result.value
    metrics.wireKb = Math.round([...wire.values()].reduce((a, b) => a + b, 0) / 1024)
    metrics.wallMs = Date.now() - started
    metrics.cdnRequests = cdn.requests
    metrics.cdnNetwork = cdn.requests - cdn.fromCache
    metrics.sandboxForced = opts.sandbox ?? null
    metrics.console = consoleLines.filter((l) => /\[nexow\]|error|warn/i.test(l)).slice(0, 40)
    // WHICH APP DID WE MEASURE? The dashboard is behind an auth wall, so an
    // unauthenticated profile measures the sign-in shell — the client bundle still
    // downloads and boots, so bytes/TBT are real, but nothing about the canvas is.
    // The app's own boot line only prints once a session hydrates the workspace.
    metrics.phase = metrics.bootTrace ? 'workspace' : 'auth-wall'
    return metrics
  } finally {
    cdp.close()
    child.kill('SIGKILL')
    if (!profile) await rm(profileDir, { recursive: true, force: true }).catch(() => {})
  }
}

/** Open a real window against a kept profile so a session can be established once. */
async function login(url, profile) {
  if (!profile) { console.error('--login needs --profile <dir> to sign into'); process.exit(1) }
  await mkdir(profile, { recursive: true })
  console.log(`\n  Opening ${url} with profile ${profile}.`)
  console.log('  Sign in, then close the window. The session is reused by later runs.\n')
  const { child, cdp } = await launchChrome(profile, { headless: false })
  const { targetId } = await cdp.send('Target.createTarget', { url })
  void targetId
  await new Promise((resolve) => child.on('exit', resolve))
  cdp.close()
  console.log('  Saved. Now run:  node scripts/perf-audit.mjs --profile ' + profile + '\n')
}

const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && !Number.isNaN(x)).sort((a, b) => a - b)
  if (!v.length) return null
  const m = Math.floor(v.length / 2)
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2)
}

function rate(key, value, B) {
  const b = B[key]
  if (!b || value == null) return 'n/a'
  if (value <= b.good) return 'good'
  if (value <= b.poor) return 'needs-improvement'
  return 'poor'
}

const ICON = { good: '✅', 'needs-improvement': '⚠️ ', poor: '❌', 'n/a': '  ' }

function report(summary) {
  const B = budgets(summary.throttle)
  const L = []
  L.push('')
  L.push(`  ${summary.label}  —  ${summary.url}`)
  L.push(`  ${summary.runs} cold loads, median  ·  throttle: ${summary.throttle}  ·  ${summary.at}`)
  L.push(summary.phase === 'workspace'
    ? '  measured: the signed-in workspace'
    : '  measured: the AUTH WALL — the bundle boots, but no account hydrates and no canvas mounts.\n            Re-run with --login --profile <dir> to measure the real app.')
  L.push('')
  L.push('  METRIC          MEDIAN      RATING')
  L.push('  ' + '─'.repeat(46))
  for (const k of Object.keys(B)) {
    const v = summary.median[k]
    const r = rate(k, v, B)
    const shown = v == null ? '—' : B[k].unit === 'ms' ? `${v} ms` : String(v)
    L.push(`  ${ICON[r]} ${B[k].label.padEnd(12)} ${shown.padStart(9)}   ${r}`)
  }
  L.push('')
  L.push('  LOAD')
  L.push(`     requests            ${summary.median.requests}`)
  L.push(`     transferred         ${summary.median.wireKb} KB`)
  L.push(`     decoded             ${summary.median.decodedKb} KB`)
  L.push(`     DOM nodes           ${summary.median.domNodes}`)
  if (summary.median.heapMb != null) L.push(`     JS heap             ${summary.median.heapMb} MB`)
  L.push(`     long tasks          ${summary.median.longTasks} (longest ${summary.median.longestTask} ms)`)
  if (summary.byType) {
    L.push('')
    L.push('  BY RESOURCE TYPE')
    for (const [k, v] of Object.entries(summary.byType).sort((a, b) => b[1].kb - a[1].kb)) {
      L.push(`     ${k.padEnd(18)} ${String(v.count).padStart(4)} req  ${String(v.kb).padStart(6)} KB`)
    }
  }
  if (summary.bootTrace) {
    L.push('')
    L.push("  THE APP'S OWN BOOT BREAKDOWN")
    L.push(`     ${summary.bootTrace}`)
  }
  L.push('')
  L.push(`  Thresholds: ${SOURCES.join('  ·  ')}`)
  L.push('')
  return L.join('\n')
}

function compare(a, b) {
  const B = budgets(b.throttle)
  const L = ['', `  ${a.label} → ${b.label}`, '', '  METRIC          ' + a.label.padStart(10) + b.label.padStart(12) + '        Δ', '  ' + '─'.repeat(56)]
  for (const k of Object.keys(B)) {
    const x = a.median[k]; const y = b.median[k]
    if (x == null || y == null) continue
    const d = y - x
    const pct = x ? Math.round((d / x) * 100) : 0
    const arrow = d === 0 ? '  ' : d < 0 ? '↓' : '↑'
    L.push(`  ${ICON[rate(k, y, B)]} ${B[k].label.padEnd(12)} ${String(x).padStart(9)} ${String(y).padStart(11)}   ${arrow} ${pct > 0 ? '+' : ''}${pct}%`)
  }
  for (const k of ['requests', 'wireKb', 'decodedKb', 'cdnRequests', 'cdnNetwork']) {
    const x = a.median[k]; const y = b.median[k]
    if (x == null || y == null) continue
    const pct = x ? Math.round(((y - x) / x) * 100) : 0
    L.push(`     ${k.padEnd(15)} ${String(x).padStart(9)} ${String(y).padStart(11)}   ${pct > 0 ? '+' : ''}${pct}%`)
  }
  L.push('')
  return L.join('\n')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  if (args.compare) {
    const [a, b] = await Promise.all(args.compare.slice(0, 2).map(async (p) => JSON.parse(await readFile(p, 'utf8'))))
    if (a.phase !== b.phase) {
      console.error(`refusing to compare: "${a.label}" measured ${a.phase}, "${b.label}" measured ${b.phase}`)
      process.exit(1)
    }
    console.log(compare(a, b))
    return
  }

  if (args.bundle) {
    const b = await bundleReport(args.bundle)
    console.log(b.text)
    await mkdir(args.out, { recursive: true })
    await writeFile(join(args.out, 'bundle.json'), JSON.stringify(b, null, 2))
    return
  }

  if (args.login) { await login(args.url, args.profile); return }

  if (!(args.throttle in THROTTLE)) {
    console.error(`--throttle must be one of: ${Object.keys(THROTTLE).join(', ')}`)
    process.exit(1)
  }

  process.stderr.write(`measuring ${args.url} — ${args.runs} cold loads (throttle: ${args.throttle})\n`)
  const runs = []
  for (let i = 0; i < args.runs; i++) {
    process.stderr.write(`  run ${i + 1}/${args.runs}… `)
    try {
      const m = await measureOnce(args.url, args.throttle, args.settle, args.profile, { cache: args.cache, sandbox: args.sandbox })
      runs.push(m)
      process.stderr.write(`fcp ${m.fcp}ms lcp ${m.lcp}ms tbt ${m.tbt}ms\n`)
    } catch (err) {
      process.stderr.write(`FAILED: ${err.message}\n`)
    }
  }
  if (!runs.length) {
    console.error('every run failed — is the server up at ' + args.url + '?')
    process.exit(1)
  }

  const keys = ['ttfb', 'fcp', 'lcp', 'cls', 'tbt', 'interactive', 'requests', 'wireKb', 'decodedKb',
    'cdnRequests', 'cdnNetwork', 'longTasks', 'longestTask', 'heapMb', 'domNodes', 'load', 'domContentLoaded']
  const summary = {
    label: args.label,
    url: args.url,
    runs: runs.length,
    throttle: args.throttle,
    at: new Date().toISOString(),
    median: Object.fromEntries(keys.map((k) => [k, median(runs.map((r) => k === 'interactive' ? r.appReady : r[k]))])),
    byType: runs[0].byType,
    bootTrace: runs.map((r) => r.bootTrace).find(Boolean) ?? null,
    phase: runs.some((r) => r.phase === 'workspace') ? 'workspace' : 'auth-wall',
    raw: runs
  }
  // cls is a fraction — median() rounds, so recompute it unrounded.
  const clsVals = runs.map((r) => r.cls).sort((a, b) => a - b)
  summary.median.cls = clsVals[Math.floor(clsVals.length / 2)]

  await mkdir(args.out, { recursive: true })
  const file = join(args.out, `${args.label}.json`)
  await writeFile(file, JSON.stringify(summary, null, 2))
  console.log(report(summary))
  process.stderr.write(`recorded → ${file}\n`)
}

main().catch((err) => { console.error(err); process.exit(1) })
