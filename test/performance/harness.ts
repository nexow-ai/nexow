// Shared plumbing for the local performance suite (test/performance/*).
//
// Node-only: process + /proc snapshots, HTTP timings against a running `bun
// dev`, and an optional spawn of scripts/perf-audit.mjs for browser vitals.
// No Playwright, no extra deps, no Supabase keys required.

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, freemem, loadavg, totalmem } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

export const BASE_URL = (process.env.PERF_BASE_URL || 'http://localhost:3000').replace(/\/$/, '')
export const WANT_BROWSER = process.env.PERF_UI === '1'
export const REPORT_DIR = process.env.PERF_OUT || '.perf'

export type Grade = 'GOOD' | 'NEEDS IMPROVEMENT' | 'BAD' | 'n/a'

/** Local `nuxt dev` budgets — looser than production web.dev CWV because Vite
 *  serves unminified modules and the first SSR compile is cold. Numbers are
 *  printed in the report so they can be checked rather than trusted. */
export const THRESHOLDS = {
  memoryRssMb: { good: 512, poor: 1024, unit: 'MB', label: 'Test RSS', why: 'Vitest worker RSS after the run' },
  memoryHeapMb: { good: 256, poor: 512, unit: 'MB', label: 'Test heap', why: 'V8 heap used' },
  memoryDeltaMb: { good: 96, poor: 256, unit: 'MB', label: 'RSS delta', why: 'Growth during this suite' },
  serverRssMb: { good: 768, poor: 1536, unit: 'MB', label: 'Server RSS', why: 'nuxt/vite process tree, if found' },
  cpuPct: { good: 60, poor: 90, unit: '%', label: 'CPU (run)', why: '% of wall time this process burned' },
  serverCpuPct: { good: 120, poor: 300, unit: '%', label: 'Server CPU', why: 'nuxt/vite tree % of one core during the run' },
  loadPerCore: { good: 0.7, poor: 1.4, unit: '', label: 'Load/core', why: '1-min load average / CPU count' },
  pageTtfbMs: { good: 250, poor: 1000, unit: 'ms', label: 'Page TTFB', why: 'Warm localhost HTML (headers)' },
  pageTotalMs: { good: 800, poor: 2500, unit: 'ms', label: 'Page download', why: 'Warm localhost HTML (full body)' },
  apiMs: { good: 150, poor: 600, unit: 'ms', label: 'API latency', why: 'Keyless / public JSON routes' },
  transferKb: { good: 400, poor: 2000, unit: 'KB', label: 'Probe bytes', why: 'Sum of bodies this suite downloaded' },
  spaShellKb: { good: 150, poor: 400, unit: 'KB', label: 'SPA shell', why: 'SSR-false document size in dev' },
  contentMs: { good: 800, poor: 2500, unit: 'ms', label: 'Shell render', why: 'Time until HTML contains the expected marker' },
  fcpMs: { good: 3000, poor: 6000, unit: 'ms', label: 'FCP', why: 'Dev-budget first contentful paint (web.dev good is 1.8s prod)' },
  lcpMs: { good: 4000, poor: 8000, unit: 'ms', label: 'LCP', why: 'Dev-budget LCP (web.dev good is 2.5s prod)' },
  cls: { good: 0.1, poor: 0.25, unit: '', label: 'CLS', why: 'https://web.dev/articles/vitals' },
  tbtMs: { good: 400, poor: 1000, unit: 'ms', label: 'TBT', why: 'Dev-budget total blocking time' }
} as const

export type ThresholdKey = keyof typeof THRESHOLDS

export interface HttpProbe {
  url: string
  path: string
  status: number
  ttfbMs: number | null
  totalMs: number | null
  bytes: number
  contentType: string | null
  marker: string | null
  markerFound: boolean
  error: string | null
  supabaseMissing: boolean
}

export interface Snapshot {
  at: string
  rssMb: number
  heapMb: number
  heapTotalMb: number
  externalMb: number
  cpuUserMs: number
  cpuSystemMs: number
  load1: number
  loadPerCore: number
  freeMb: number
  totalMb: number
  fsRead: number
  fsWrite: number
  netRx: number | null
  netTx: number | null
  serverPid: number | null
  serverRssMb: number | null
  serverCpuMs: number | null
  serverIoRead: number | null
  serverIoWrite: number | null
}

export interface BrowserVitals {
  ttfb: number | null
  fcp: number | null
  lcp: number | null
  cls: number | null
  tbt: number | null
  phase: string | null
  wireKb: number | null
  heapMb: number | null
  error: string | null
}

export interface Rated {
  key: ThresholdKey
  value: number | null
  grade: Grade
  note?: string
}

export interface CategoryResult {
  name: string
  grade: Grade
  ratings: Rated[]
  notes: string[]
}

export interface Evaluation {
  overall: Grade
  reasons: string[]
  hints: string[]
  categories: CategoryResult[]
  limitations: string[]
}

const MB = 1024 * 1024

export function rate(value: number | null, key: ThresholdKey): Grade {
  if (value == null || Number.isNaN(value)) return 'n/a'
  const { good, poor } = THRESHOLDS[key]
  if (value <= good) return 'GOOD'
  if (value <= poor) return 'NEEDS IMPROVEMENT'
  return 'BAD'
}

export function worst(grades: Grade[]): Grade {
  if (grades.includes('BAD')) return 'BAD'
  if (grades.includes('NEEDS IMPROVEMENT')) return 'NEEDS IMPROVEMENT'
  if (grades.includes('GOOD')) return 'GOOD'
  return 'n/a'
}

function readNetDev(): { rx: number, tx: number } | null {
  try {
    const text = readFileSync('/proc/net/dev', 'utf8')
    let rx = 0
    let tx = 0
    for (const line of text.split('\n').slice(2)) {
      const parts = line.trim().split(/[:\s]+/)
      if (parts.length < 10 || parts[0] === 'lo') continue
      rx += Number(parts[1]) || 0
      tx += Number(parts[9]) || 0
    }
    return { rx, tx }
  }
  catch {
    return null
  }
}

export function findNuxtDevPid(): number | null {
  try {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue
      let cmd = ''
      try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8') }
      catch { continue }
      const looksLikeDev = (cmd.includes('nuxt') || cmd.includes('nuxi')) && cmd.includes('dev')
      if (looksLikeDev) return Number(pid)
    }
  }
  catch { /* not Linux or /proc is hidden */ }
  return null
}

function parseProcStat(pid: number): { ppid: number, cpuMs: number } | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const close = stat.lastIndexOf(')')
    if (close < 0) return null
    const rest = stat.slice(close + 2).split(' ')
    const ppid = Number(rest[1])
    const utime = Number(rest[11])
    const stime = Number(rest[12])
    if (![ppid, utime, stime].every(Number.isFinite)) return null
    // Linux USER_HZ is 100 on every machine this suite is expected to run on.
    return { ppid, cpuMs: ((utime + stime) / 100) * 1000 }
  }
  catch { return null }
}

function walkProcTree(root: number): number[] {
  const kids = new Map<number, number[]>()
  try {
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      const pid = Number(name)
      const parsed = parseProcStat(pid)
      if (!parsed) continue
      const list = kids.get(parsed.ppid)
      if (list) list.push(pid)
      else kids.set(parsed.ppid, [pid])
    }
  }
  catch { return [root] }
  const out: number[] = []
  const stack = [root]
  const seen = new Set<number>()
  while (stack.length) {
    const pid = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    out.push(pid)
    const children = kids.get(pid)
    if (children) for (const child of children) stack.push(child)
  }
  return out
}

function readProcRssKb(pid: number): number | null {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    const m = status.match(/^VmRSS:\s+(\d+)\s+kB$/m)
    return m ? Number(m[1]) : null
  }
  catch { return null }
}

function readProcIo(pid: number): { read: number, write: number } | null {
  try {
    const io = readFileSync(`/proc/${pid}/io`, 'utf8')
    const read = Number(io.match(/^read_bytes:\s+(\d+)/m)?.[1] ?? '')
    const write = Number(io.match(/^write_bytes:\s+(\d+)/m)?.[1] ?? '')
    if (!Number.isFinite(read) || !Number.isFinite(write)) return null
    return { read, write }
  }
  catch { return null }
}

function readServerTree(root: number): { rssMb: number, cpuMs: number, ioRead: number | null, ioWrite: number | null } {
  let rssKb = 0
  let cpuMs = 0
  let ioRead = 0
  let ioWrite = 0
  let sawIo = false
  for (const pid of walkProcTree(root)) {
    const rss = readProcRssKb(pid)
    if (rss != null) rssKb += rss
    const stat = parseProcStat(pid)
    if (stat) cpuMs += stat.cpuMs
    const io = readProcIo(pid)
    if (io) {
      sawIo = true
      ioRead += io.read
      ioWrite += io.write
    }
  }
  return {
    rssMb: rssKb / 1024,
    cpuMs,
    ioRead: sawIo ? ioRead : null,
    ioWrite: sawIo ? ioWrite : null
  }
}

export function snapshot(): Snapshot {
  const mem = process.memoryUsage()
  const cpu = process.cpuUsage()
  const usage = process.resourceUsage()
  const net = readNetDev()
  const ncpu = Math.max(1, cpus().length)
  const serverPid = findNuxtDevPid()
  const server = serverPid != null ? readServerTree(serverPid) : null
  return {
    at: new Date().toISOString(),
    rssMb: mem.rss / MB,
    heapMb: mem.heapUsed / MB,
    heapTotalMb: mem.heapTotal / MB,
    externalMb: mem.external / MB,
    cpuUserMs: cpu.user / 1000,
    cpuSystemMs: cpu.system / 1000,
    load1: loadavg()[0] ?? 0,
    loadPerCore: (loadavg()[0] ?? 0) / ncpu,
    freeMb: freemem() / MB,
    totalMb: totalmem() / MB,
    fsRead: usage.fsRead,
    fsWrite: usage.fsWrite,
    netRx: net?.rx ?? null,
    netTx: net?.tx ?? null,
    serverPid,
    serverRssMb: server?.rssMb ?? null,
    serverCpuMs: server?.cpuMs ?? null,
    serverIoRead: server?.ioRead ?? null,
    serverIoWrite: server?.ioWrite ?? null
  }
}

export function cpuPctBetween(start: Snapshot, end: Snapshot, wallMs: number): number | null {
  if (wallMs <= 0) return null
  const used = (end.cpuUserMs - start.cpuUserMs) + (end.cpuSystemMs - start.cpuSystemMs)
  return (used / wallMs) * 100
}

export function serverCpuPctBetween(start: Snapshot, end: Snapshot, wallMs: number): number | null {
  if (wallMs <= 0 || start.serverCpuMs == null || end.serverCpuMs == null) return null
  return ((end.serverCpuMs - start.serverCpuMs) / wallMs) * 100
}

export async function probeHttp(path: string, opts: {
  timeoutMs?: number
  marker?: string | null
} = {}): Promise<HttpProbe> {
  const timeoutMs = opts.timeoutMs ?? 4000
  const url = path.startsWith('http') ? path : `${BASE_URL}${path}`
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const t0 = performance.now()
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'nexow-perf-suite/1.0' }
    })
    const ttfbMs = performance.now() - t0
    const buf = Buffer.from(await res.arrayBuffer())
    const totalMs = performance.now() - t0
    const body = buf.toString('utf8', 0, Math.min(buf.byteLength, 256_000))
    const marker = opts.marker ?? null
    const supabaseMissing = /URL and Key are required to create a Supabase client/i.test(body)
    return {
      url,
      path,
      status: res.status,
      ttfbMs,
      totalMs,
      bytes: buf.byteLength,
      contentType: res.headers.get('content-type'),
      marker,
      markerFound: marker ? body.includes(marker) : false,
      error: null,
      supabaseMissing
    }
  }
  catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const aborted = /abort/i.test(message)
    return {
      url,
      path,
      status: 0,
      ttfbMs: null,
      totalMs: performance.now() - t0,
      bytes: 0,
      contentType: null,
      marker: opts.marker ?? null,
      markerFound: false,
      error: aborted ? `timeout after ${timeoutMs}ms` : message,
      supabaseMissing: false
    }
  }
  finally {
    clearTimeout(timer)
  }
}

export async function serverUp(timeoutMs = 2000): Promise<boolean> {
  const hit = await probeHttp('/api/health', { timeoutMs })
  return hit.status > 0
}

export async function runBrowserAudit(): Promise<BrowserVitals> {
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/snap/bin/chromium']
    .find((p) => existsSync(p))
  if (!chrome) {
    return { ttfb: null, fcp: null, lcp: null, cls: null, tbt: null, phase: null, wireKb: null, heapMb: null, error: 'no Chrome/Chromium binary' }
  }
  const script = join(process.cwd(), 'scripts/perf-audit.mjs')
  if (!existsSync(script)) {
    return { ttfb: null, fcp: null, lcp: null, cls: null, tbt: null, phase: null, wireKb: null, heapMb: null, error: 'scripts/perf-audit.mjs missing' }
  }
  const out = REPORT_DIR
  await mkdir(out, { recursive: true })
  const child = spawn(process.execPath, [
    script,
    '--url', BASE_URL,
    '--runs', '1',
    '--settle', '4000',
    '--throttle', 'none',
    '--label', 'vitest-perf',
    '--out', out
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stdout?.resume()
  child.stderr.on('data', (d) => { stderr += d })
  const timeoutMs = 100_000
  const code: number = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      setTimeout(() => { if (!child.killed) child.kill('SIGKILL') }, 2000)
      resolve(124)
    }, timeoutMs)
    child.on('exit', (c) => {
      clearTimeout(timer)
      resolve(c ?? 1)
    })
  })
  if (code !== 0) {
    const hint = stderr.trim().split('\n').slice(-3).join(' | ')
    const reason = code === 124 ? `perf-audit timed out after ${timeoutMs}ms` : (hint || `perf-audit exited ${code}`)
    return { ttfb: null, fcp: null, lcp: null, cls: null, tbt: null, phase: null, wireKb: null, heapMb: null, error: reason }
  }
  try {
    const raw = JSON.parse(readFileSync(join(out, 'vitest-perf.json'), 'utf8')) as {
      median?: Record<string, number | null>
      phase?: string
    }
    const m = raw.median ?? {}
    return {
      ttfb: m.ttfb ?? null,
      fcp: m.fcp ?? null,
      lcp: m.lcp ?? null,
      cls: m.cls ?? null,
      tbt: m.tbt ?? null,
      phase: raw.phase ?? null,
      wireKb: m.wireKb ?? null,
      heapMb: m.heapMb ?? null,
      error: null
    }
  }
  catch (err) {
    return { ttfb: null, fcp: null, lcp: null, cls: null, tbt: null, phase: null, wireKb: null, heapMb: null, error: err instanceof Error ? err.message : String(err) }
  }
}

function rated(key: ThresholdKey, value: number | null, note?: string): Rated {
  return { key, value, grade: rate(value, key), note }
}

export function evaluate(input: {
  start: Snapshot
  end: Snapshot
  wallMs: number
  pages: HttpProbe[]
  apis: HttpProbe[]
  browser: BrowserVitals | null
  serverWasUp: boolean
}): Evaluation {
  const { start, end, wallMs, pages, apis, browser, serverWasUp } = input
  const limitations: string[] = []
  const hints: string[] = []
  const reasons: string[] = []

  const cpu = wallMs >= 2000 ? cpuPctBetween(start, end, wallMs) : null
  const serverCpu = serverCpuPctBetween(start, end, wallMs)
  const rssDelta = end.rssMb - start.rssMb
  const transferKb = [...pages, ...apis].reduce((n, p) => n + p.bytes, 0) / 1024

  const memory: CategoryResult = {
    name: 'memory',
    grade: 'n/a',
    ratings: [
      rated('memoryRssMb', end.rssMb),
      rated('memoryHeapMb', end.heapMb),
      rated('memoryDeltaMb', Math.max(0, rssDelta)),
      rated('serverRssMb', end.serverRssMb)
    ],
    notes: []
  }
  memory.grade = worst(memory.ratings.filter((r) => r.key !== 'serverRssMb' || end.serverRssMb != null).map((r) => r.grade))

  const cpuCat: CategoryResult = {
    name: 'cpu',
    grade: 'n/a',
    ratings: [
      rated('cpuPct', cpu),
      rated('serverCpuPct', serverCpu),
      rated('loadPerCore', end.loadPerCore)
    ],
    notes: wallMs < 2000 ? ['Test-process CPU is not rated on runs shorter than 2s (startup spike).'] : []
  }
  cpuCat.grade = worst(cpuCat.ratings.map((r) => r.grade))

  const spa = pages.find((p) => p.path === '/' && p.status === 200)
  const bandwidth: CategoryResult = {
    name: 'bandwidth',
    grade: 'n/a',
    ratings: [
      rated('transferKb', transferKb),
      rated('spaShellKb', spa ? spa.bytes / 1024 : null)
    ],
    notes: []
  }
  bandwidth.grade = worst(bandwidth.ratings.map((r) => r.grade))
  const changelog = pages.find((p) => p.path === '/docs/changelog' && p.status === 200)
  if (changelog && changelog.bytes > 200_000) {
    bandwidth.notes.push(`/docs/changelog is ${(changelog.bytes / 1024).toFixed(0)} KB of SSR HTML and dominates probe bytes.`)
  }

  const warmPages = pages.filter((p) => p.status === 200 && p.ttfbMs != null)
  const worstTtfb = warmPages.length ? Math.max(...warmPages.map((p) => p.ttfbMs!)) : null
  const worstTotal = warmPages.length ? Math.max(...warmPages.map((p) => p.totalMs ?? 0)) : null
  const okApis = apis.filter((p) => p.status > 0 && p.totalMs != null && !p.error)
  const worstApi = okApis.length ? Math.max(...okApis.map((p) => p.totalMs!)) : null

  const uiLoad: CategoryResult = {
    name: 'ui-load',
    grade: 'n/a',
    ratings: [
      rated('pageTtfbMs', worstTtfb),
      rated('pageTotalMs', worstTotal),
      rated('apiMs', worstApi)
    ],
    notes: []
  }

  const timedOut = pages.filter((p) => p.status === 0 || p.error)
  const ssrFails = pages.filter((p) => p.supabaseMissing || (p.status >= 500 && p.path !== '/'))
  if (ssrFails.length) {
    uiLoad.notes.push(`SSR routes failed without Supabase public env: ${ssrFails.map((p) => p.path).join(', ')}`)
    limitations.push('SSR pages (/docs, /community, …) 500 until NUXT_PUBLIC_SUPABASE_URL and NUXT_PUBLIC_SUPABASE_KEY are set. Client-only `/` and `/share` still load.')
  }
  if (timedOut.length) {
    uiLoad.notes.push(`Timed out or unreachable: ${timedOut.map((p) => p.path).join(', ')}`)
    limitations.push('A first Vite compile of an SSR page can exceed the probe timeout. Re-run against a warmed `bun dev`.')
  }
  if (!serverWasUp) {
    uiLoad.notes.push(`No server at ${BASE_URL}`)
    limitations.push(`Start \`bun dev\` (or set PERF_BASE_URL) and re-run to measure UI load.`)
    if (end.serverPid != null) {
      limitations.push(`A nuxt/vite process was visible (pid ${end.serverPid}) but HTTP to ${BASE_URL} failed — check the port or that the runner can reach localhost.`)
    }
  }
  uiLoad.grade = worst(uiLoad.ratings.map((r) => r.grade))
  if (timedOut.length) uiLoad.grade = worst([uiLoad.grade, 'NEEDS IMPROVEMENT'])
  if (!serverWasUp) uiLoad.grade = 'NEEDS IMPROVEMENT'

  const rendered = pages.filter((p) => p.marker && p.status === 200)
  const worstContent = rendered.length
    ? Math.max(...rendered.map((p) => p.markerFound ? (p.totalMs ?? 0) : Infinity))
    : null
  const contentValue = worstContent != null && Number.isFinite(worstContent) ? worstContent : null
  const render: CategoryResult = {
    name: 'render',
    grade: 'n/a',
    ratings: [
      rated('contentMs', contentValue),
      rated('fcpMs', browser?.fcp ?? null),
      rated('lcpMs', browser?.lcp ?? null),
      rated('cls', browser?.cls ?? null),
      rated('tbtMs', browser?.tbt ?? null)
    ],
    notes: []
  }
  if (spa && spa.status === 200) {
    render.notes.push('`/` is ssr:false — HTML is the SPA shell. Canvas/data hydrate only after client boot (and a session).')
  }
  if (!WANT_BROWSER) {
    render.notes.push('Browser vitals skipped. Re-run `bun run test:perf` (sets PERF_UI=1) to collect FCP/LCP/CLS/TBT via scripts/perf-audit.mjs.')
  }
  else if (browser?.error) {
    render.notes.push(`Browser audit skipped: ${browser.error}`)
    limitations.push(browser.error)
  }
  else if (browser?.phase === 'auth-wall') {
    render.notes.push('Chrome measured the AUTH WALL, not a signed-in workspace. Use `node scripts/perf-audit.mjs --login --profile .perf/profile` to measure the canvas.')
  }
  const missingMarkers = rendered.filter((p) => !p.markerFound)
  if (missingMarkers.length) {
    render.notes.push(`Expected marker missing on: ${missingMarkers.map((p) => p.path).join(', ')}`)
  }
  render.grade = worst(render.ratings.map((r) => r.grade))
  if (missingMarkers.length) render.grade = worst([render.grade, 'BAD'])

  const categories = [memory, cpuCat, bandwidth, uiLoad, render]
  let overall = worst(categories.map((c) => c.grade))
  if (!serverWasUp && overall === 'GOOD') overall = 'NEEDS IMPROVEMENT'

  if (overall === 'GOOD') {
    reasons.push('Every collected category stayed inside its GOOD budget for local `nuxt dev`.')
  }
  else {
    for (const cat of categories) {
      const bad = cat.ratings.filter((r) => r.grade === 'BAD' || r.grade === 'NEEDS IMPROVEMENT')
      if (!bad.length && cat.grade === 'GOOD') continue
      if (cat.grade === 'n/a' && !cat.notes.length) continue
      if (cat.grade === 'BAD' || cat.grade === 'NEEDS IMPROVEMENT') {
        const bits = bad.map((r) => {
          const t = THRESHOLDS[r.key]
          const shown = r.value == null ? 'n/a' : `${r.value.toFixed(t.unit === '' ? 3 : 1)} ${t.unit}`.trim()
          return `${t.label} ${shown} (good ≤ ${t.good}${t.unit ? ' ' + t.unit : ''})`
        })
        reasons.push(`${cat.name}: ${bits.join('; ') || cat.notes.join('; ')}`)
      }
    }
    if (!serverWasUp) reasons.push(`Server was not reachable at ${BASE_URL}.`)
    if (ssrFails.length) reasons.push('SSR data-render paths were not measurable (missing Supabase public URL/key).')
  }

  if (memory.grade !== 'GOOD') hints.push('A long-lived `bun dev` Vite tree often sits above 1 GB after compiling SSR routes. Restart the server to confirm it is not a leak; inspect widget sandboxes and IndexedDB caches (app/monitor) if RSS keeps climbing across repeats.')
  if (cpuCat.grade !== 'GOOD') hints.push('High CPU on an idle probe usually means the Vite/Nitro compile is still warm-up, or a scheduled task is looping — scheduled bots/widgets error without NUXT_SUPABASE_SECRET_KEY.')
  if (bandwidth.grade !== 'GOOD') hints.push('Dev shells are larger than production. Compare a build with `node scripts/perf-audit.mjs --bundle .output/public`.')
  if (uiLoad.grade !== 'GOOD') hints.push(serverWasUp
    ? 'Warm the server once, then re-run. First SSR compile after boot is expected to be slow.'
    : 'Start `bun dev` and re-run this file.')
  if (render.grade !== 'GOOD' || !WANT_BROWSER) {
    hints.push('For real paint metrics: `bun run test:perf`. For the signed-in workspace: `node scripts/perf-audit.mjs --login --profile .perf/profile`.')
  }
  if (ssrFails.length) hints.push('Set NUXT_PUBLIC_SUPABASE_URL and NUXT_PUBLIC_SUPABASE_KEY (dummy values work for SSR boot; no live Supabase required for `/` or `/api/health`).')

  return { overall, reasons, hints: [...new Set(hints)], categories, limitations }
}

function fmt(n: number | null, digits = 1): string {
  if (n == null || Number.isNaN(n)) return '—'
  return n.toFixed(digits)
}

export function formatReport(input: {
  evaluation: Evaluation
  start: Snapshot
  end: Snapshot
  wallMs: number
  pages: HttpProbe[]
  apis: HttpProbe[]
  browser: BrowserVitals | null
  serverWasUp: boolean
}): string {
  const { evaluation: ev, start, end, wallMs, pages, apis, browser, serverWasUp } = input
  const L: string[] = ['']
  L.push('════════════════════════════════════════════════════════════')
  L.push('  NEXOW PERFORMANCE EVALUATION')
  L.push('════════════════════════════════════════════════════════════')
  L.push(`  Target     ${BASE_URL}`)
  L.push(`  At         ${end.at}`)
  L.push(`  Wall       ${fmt(wallMs, 0)} ms`)
  L.push(`  Server     ${serverWasUp ? `up${end.serverPid ? ` (pid ${end.serverPid}, rss ${fmt(end.serverRssMb, 0)} MB)` : ''}` : 'DOWN — start `bun dev` to measure UI'}`)
  L.push(`  Browser    ${WANT_BROWSER ? (browser?.error ? `error: ${browser.error}` : `phase=${browser?.phase ?? '?'}`) : 'skipped (PERF_UI!=1)'}`)
  L.push('')

  const icon: Record<Grade, string> = {
    GOOD: 'GOOD',
    'NEEDS IMPROVEMENT': 'NEEDS IMPROVEMENT',
    BAD: 'BAD',
    'n/a': 'n/a'
  }

  for (const cat of ev.categories) {
    L.push(`  ${cat.name.toUpperCase().padEnd(12)} ${icon[cat.grade]}`)
    for (const r of cat.ratings) {
      const t = THRESHOLDS[r.key]
      const shown = r.value == null ? '—' : `${fmt(r.value, t.unit === '' ? 3 : 1)} ${t.unit}`.trim()
      L.push(`    ${t.label.padEnd(16)} ${shown.padStart(14)}   ${r.grade}`)
    }
    for (const n of cat.notes) L.push(`    · ${n}`)
    L.push('')
  }

  L.push('  SYSTEM (info)')
  L.push(`    cores / load1      ${cpus().length} / ${fmt(end.load1, 2)}`)
  L.push(`    mem free/total     ${fmt(end.freeMb, 0)} / ${fmt(end.totalMb, 0)} MB`)
  L.push(`    test heap/rss      ${fmt(end.heapMb, 1)} / ${fmt(end.rssMb, 1)} MB  (start rss ${fmt(start.rssMb, 1)})`)
  L.push(`    fs read/write      ${end.fsRead - start.fsRead} / ${end.fsWrite - start.fsWrite} ops`)
  if (end.netRx != null && start.netRx != null) {
    L.push(`    host rx/tx delta   ${fmt((end.netRx - start.netRx) / 1024, 1)} / ${fmt(((end.netTx ?? 0) - (start.netTx ?? 0)) / 1024, 1)} KB`)
  }
  if (end.serverIoRead != null && start.serverIoRead != null) {
    L.push(`    server disk Δ      +${fmt((end.serverIoRead - start.serverIoRead) / 1024, 1)} KB read  +${fmt(((end.serverIoWrite ?? 0) - (start.serverIoWrite ?? 0)) / 1024, 1)} KB write`)
  }
  L.push('')

  L.push('  PAGE PROBES')
  for (const p of pages) {
    const mark = p.marker ? (p.markerFound ? 'marker✓' : 'marker✗') : ''
    const err = p.error || (p.supabaseMissing ? 'supabase-env' : '')
    L.push(`    ${String(p.status).padStart(3)} ${p.path.padEnd(22)} ttfb ${fmt(p.ttfbMs, 0).padStart(5)} ms  body ${fmt(p.totalMs, 0).padStart(5)} ms  ${fmt(p.bytes / 1024, 1).padStart(7)} KB  ${mark} ${err}`.trimEnd())
  }
  L.push('')
  L.push('  API PROBES')
  for (const p of apis) {
    L.push(`    ${String(p.status).padStart(3)} ${p.path.padEnd(42)} ${fmt(p.totalMs, 0).padStart(5)} ms  ${fmt(p.bytes / 1024, 1)} KB${p.error ? `  ${p.error}` : ''}`)
  }
  L.push('')

  L.push('  THRESHOLDS (local nuxt dev)')
  for (const [key, t] of Object.entries(THRESHOLDS)) {
    L.push(`    ${t.label.padEnd(16)} good ≤ ${t.good}${t.unit ? ' ' + t.unit : ''}   poor ≤ ${t.poor}${t.unit ? ' ' + t.unit : ''}   (${t.why})`)
    void key
  }
  L.push('')
  L.push(`  OVERALL  ${ev.overall}`)
  for (const r of ev.reasons) L.push(`    why: ${r}`)
  if (ev.limitations.length) {
    L.push('')
    L.push('  LIMITATIONS')
    for (const n of ev.limitations) L.push(`    · ${n}`)
  }
  if (ev.overall !== 'GOOD' && ev.hints.length) {
    L.push('')
    L.push('  HINTS')
    for (const h of ev.hints) L.push(`    · ${h}`)
  }
  L.push('════════════════════════════════════════════════════════════')
  L.push('')
  return L.join('\n')
}

export async function writeReportJson(payload: unknown): Promise<string> {
  await mkdir(REPORT_DIR, { recursive: true })
  const file = join(REPORT_DIR, 'performance-last.json')
  await writeFile(file, JSON.stringify(payload, null, 2))
  return file
}
