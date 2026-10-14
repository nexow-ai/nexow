// Zero-dependency Chrome DevTools Protocol driver for the e2e perf suite.
//
// Same approach as scripts/perf-audit.mjs (system Chrome + Node's built-in WebSocket) so the
// suite adds nothing to package.json. Only what the scenarios need: launch, one page session,
// evaluate, real input events, and the CDP `Performance` domain for CPU attribution.

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Listener = (params: any) => void

export class Cdp {
  private id = 0
  private pending = new Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>()
  private listeners = new Map<string, Listener[]>()

  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (e: MessageEvent) => {
      const msg = JSON.parse(String(e.data))
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(`${msg.error.message}`))
        else p.resolve(msg.result)
        return
      }
      for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params)
    })
  }

  send<T = any>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = ++this.id
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`))
      }, 90_000)
    })
  }

  on(method: string, fn: Listener) {
    const list = this.listeners.get(method) ?? []
    list.push(fn)
    this.listeners.set(method, list)
  }

  close() {
    try { this.ws.close() } catch { /* already gone */ }
  }
}

export function findChrome(): string {
  const found = [process.env.PERF_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/snap/bin/chromium']
    .find(p => p && existsSync(p))
  if (!found) throw new Error('No Chrome/Chromium found — set PERF_CHROME to its path')
  return found
}

export interface Browser {
  cdp: Cdp
  child: ChildProcess
  profileDir: string
  close(): Promise<void>
}

/** Launch Chrome. A persistent `profile` (a signed-in session) is kept; otherwise a throwaway. */
export async function launchChrome(opts: { profile?: string, headless?: boolean, width?: number, height?: number } = {}): Promise<Browser> {
  const throwaway = !opts.profile
  const profileDir = opts.profile ?? await mkdtemp(join(tmpdir(), 'perf-e2e-'))
  if (opts.profile) await mkdir(opts.profile, { recursive: true })
  const { width = 1440, height = 900 } = opts

  const child = spawn(findChrome(), [
    ...(opts.headless === false ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    // Background tabs and occluded windows get throttled timers/rAF — that would make the
    // frame sampler lie in a headed run.
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-background-timer-throttling',
    '--enable-precise-memory-info',
    // GPU raster by default, like a real desktop; headless's software path makes every frame number
    // 2x worse (idle 33ms vs 17ms measured). PERF_GPU=0 opts out.
    ...(process.env.PERF_GPU !== '0' ? ['--use-gl=angle', '--use-angle=gl', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-zero-copy'] : []),
    '--no-first-run',
    `--window-size=${width},${height}`
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  const wsUrl = await new Promise<string>((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('Chrome did not report a DevTools endpoint')), 30_000)
    child.stderr!.on('data', (d) => {
      buf += d
      const m = buf.match(/ws:\/\/[^\s]+/)
      if (m) { clearTimeout(timer); resolve(m[0]) }
    })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited (${code})`)) })
  })

  const ws = new WebSocket(wsUrl)
  await new Promise<void>((res, rej) => {
    ws.addEventListener('open', () => res(), { once: true })
    ws.addEventListener('error', () => rej(new Error('Could not attach to Chrome')), { once: true })
  })
  const cdp = new Cdp(ws)

  return {
    cdp,
    child,
    profileDir,
    async close() {
      cdp.close()
      child.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 300))
      if (throwaway) await rm(profileDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export interface CdpMetrics {
  TaskDuration: number
  ScriptDuration: number
  LayoutDuration: number
  RecalcStyleDuration: number
  LayoutCount: number
  RecalcStyleCount: number
  JSHeapUsedSize: number
  Nodes: number
  JSEventListeners: number
  Documents: number
  Frames: number
  [k: string]: number
}

/** One browser tab with a flat CDP session. */
export class Page {
  private constructor(
    readonly browser: Browser,
    readonly sessionId: string,
    readonly consoleErrors: string[]
  ) {}

  static async open(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<Page> {
    const { cdp } = browser
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const errors: string[] = []
    const page = new Page(browser, sessionId, errors)
    // Session-scoped events carry no sessionId filter in `on`, and this driver uses one page
    // at a time, so a plain listener is correct.
    cdp.on('Runtime.exceptionThrown', (p) => {
      errors.push(String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception').slice(0, 300))
    })
    await page.send('Page.enable')
    await page.send('Runtime.enable')
    await page.send('Performance.enable', { timeDomain: 'timeTicks' })
    await page.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false })
    return page
  }

  send<T = any>(method: string, params: object = {}) {
    return this.browser.cdp.send<T>(method, params, this.sessionId)
  }

  /** Runs before any page script on every navigation. */
  addInitScript(source: string) {
    return this.send('Page.addScriptToEvaluateOnNewDocument', { source })
  }

  async goto(url: string) {
    await this.send('Page.navigate', { url })
  }

  /** Evaluate an expression; awaits promises. Throws on exception. */
  async eval<T = any>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) {
      throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    }
    return r.result.value as T
  }

  /** Poll an in-page predicate until truthy. Returns elapsed ms. */
  async waitFor(predicate: string, timeoutMs = 30_000, label = predicate): Promise<number> {
    const t0 = Date.now()
    for (;;) {
      let ok = false
      try { ok = !!(await this.eval(`!!(${predicate})`)) } catch { /* mid-navigation */ }
      if (ok) return Date.now() - t0
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out after ${timeoutMs}ms waiting for: ${label.slice(0, 120)}`)
      await sleep(50)
    }
  }

  async metrics(): Promise<CdpMetrics> {
    const { metrics } = await this.send<{ metrics: { name: string, value: number }[] }>('Performance.getMetrics')
    return Object.fromEntries(metrics.map(m => [m.name, m.value])) as CdpMetrics
  }

  async mouse(type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x: number, y: number, extra: object = {}) {
    await this.send('Input.dispatchMouseEvent', {
      type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...extra
    })
  }

  async click(x: number, y: number) {
    await this.mouse('mouseMoved', x, y)
    await this.mouse('mousePressed', x, y)
    await this.mouse('mouseReleased', x, y)
  }

  async key(key: string) {
    // Enter needs its key code and text or pages that listen for `keydown`/`keypress` ignore it.
    const extra = key === 'Enter' ? { code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 } : key === 'Escape' ? { code: 'Escape', windowsVirtualKeyCode: 27 } : {}
    await this.send('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', key, ...extra })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...extra })
  }

  async throttle(cpu: number) {
    await this.send('Emulation.setCPUThrottlingRate', { rate: cpu })
  }

  async clearCache(disabled = true) {
    await this.send('Network.enable')
    await this.send('Network.setCacheDisabled', { cacheDisabled: disabled })
    // A returning profile would otherwise serve an earlier build's chunks from the workbox precache.
    await this.send('Network.setBypassServiceWorker', { bypass: disabled })
  }
}

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
