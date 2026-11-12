// Getting a measurable, signed-in-or-equivalent workspace on screen, and measuring gestures.

import { Page, sleep, type CdpMetrics } from './cdp'
import { INSTRUMENT, type PerfEvent, type PerfLongTask } from './instrument'
import { percentile, round } from './stats'

// E2E_* (the smoke suite, test/e2e) win over PERF_*; with neither set the perf suite is unchanged.
export const BASE_URL = (process.env.E2E_URL || process.env.PERF_URL || 'http://localhost:3000').replace(/\/$/, '')

export type Auth = 'profile' | 'dev-bypass' | 'wall'

export interface LoadResult {
  auth: Auth
  /** ms from navigation start until `header.chrome-header` exists (null if it never did). */
  headerAt: number | null
  /** ms from navigation start until the boot splash has left (the user can actually use the app). */
  usableAt: number | null
  navigatedAt: number
}

/**
 * Navigate and reach the real workspace if at all possible.
 *  - `profile`: a persistent signed-in Chrome profile (scripts/perf-audit.mjs --login).
 *  - `dev-bypass`: against `nuxt dev`, import useAppBoot and force 'ready' (local-first stack).
 *  - `wall`: neither — only the auth wall is measurable.
 */
/** E2E_EMAIL / E2E_PASSWORD (else PERF_EMAIL / PERF_PASSWORD): sign in through the real wall in
 *  this browser (works against prod). */
export const CREDS = process.env.E2E_EMAIL && process.env.E2E_PASSWORD
  ? { email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }
  : process.env.PERF_EMAIL && process.env.PERF_PASSWORD
    ? { email: process.env.PERF_EMAIL, password: process.env.PERF_PASSWORD }
    : null

/** Set an <input>/<textarea> value the way a framework sees it: native setter + `input` event. */
export async function setInput(page: Page, selector: string, value: string): Promise<boolean> {
  return page.eval<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.focus();
    const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(value)});
    e.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
}

/** The wall is email-first: address + Enter, THEN the password field exists. */
export async function signIn(page: Page, creds: { email: string, password: string }) {
  await page.waitFor(`!!document.querySelector('input[type=email], input[name=email]')`, 30_000, 'email field')
  await setInput(page, 'input[type=email], input[name=email]', creds.email)
  await page.key('Enter')
  await page.waitFor(`!!document.querySelector('input[type=password]')`, 20_000, 'password field')
  await setInput(page, 'input[type=password]', creds.password)
  await page.key('Enter')
}

export async function loadApp(page: Page, opts: { profile: boolean }): Promise<LoadResult> {
  await page.goto(BASE_URL + '/')
  await page.waitFor(`!!document.querySelector('#__nuxt')?.__vue_app__`, 240_000, 'Vue app mounted')

  const hasHeader = `!!document.querySelector('header.chrome-header')`
  if (opts.profile) {
    try {
      await page.waitFor(hasHeader, 90_000, 'signed-in workspace header')
      return await settled(page, 'profile')
    } catch { /* profile expired — fall through to the bypass */ }
  }

  if (CREDS) {
    try {
      await page.waitFor(`!!document.querySelector('input[type=email], input[name=email]') || ${hasHeader}`, 60_000, 'wall or workspace')
      if (!(await page.eval<boolean>(hasHeader))) {
        await signIn(page, CREDS)
        await page.waitFor(hasHeader, 120_000, 'workspace header after sign-in')
        await sleep(2000)
        await clearOverlays(page)
        await sleep(1500)
      }
      // Measure the RETURNING-user boot: a reload now has the account's device-local state.
      await page.goto(BASE_URL + '/')
      await page.waitFor(hasHeader, 120_000, 'workspace header on reload')
      return await settled(page, 'profile')
    } catch (e) {
      console.warn(`[perf] sign-in with PERF_EMAIL failed: ${(e as Error).message}`)
    }
  }

  // Dev only: the module is addressable at its source path. Production bundles it away.
  await page.eval(`(async () => { try { const m = await import('/_nuxt/composables/account/useAppBoot.ts'); m.setBootState('ready') } catch (e) { window.__bypassError = String(e) } })()`).catch(() => {})
  // A production bundle has no source-addressable module: fail fast instead of waiting it out.
  if (await page.eval<boolean>('!!window.__bypassError').catch(() => false)) {
    return { auth: 'wall', headerAt: null, usableAt: null, navigatedAt: Date.now() }
  }
  try {
    await page.waitFor(hasHeader, 60_000, 'workspace header after bypass')
    return await settled(page, 'dev-bypass')
  } catch {
    return { auth: 'wall', headerAt: null, usableAt: null, navigatedAt: Date.now() }
  }
}

/**
 * A fresh cloud account is gated mid-session: claim-username, signup bonus, badge modals. They
 * sit on top of the workspace and swallow every click, so panel/canvas gestures would time
 * nothing. Dismiss them by button text (never a blind click on every close button — that opens
 * panels). Safe on a settled account: no dialog, no-op.
 */
export async function clearOverlays(page: Page) {
  for (let i = 0; i < 20; i++) {
    const did = await page.eval<string>(`(() => {
      const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => d.id !== 'nexow-cookie-consent' && d.getClientRects().length > 0);
      if (!dlg) return 'none';
      const name = dlg.querySelector('input[placeholder*="handle" i]');
      if (name) {
        if (!name.value) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(name, 'perf' + Math.random().toString(36).slice(2, 9)); name.dispatchEvent(new Event('input', { bubbles: true })); return 'typed username' }
      }
      const btns = [...dlg.querySelectorAll('button')].filter(b => !b.disabled);
      const pick = btns.find(b => /^(claim username|claim|got it|continue|skip|maybe later|dismiss|ok|done|start|close)\\b/i.test((b.textContent || '').trim().replace(/\\s+/g, ' ')));
      if (!pick) return 'wait';
      pick.click(); return 'clicked ' + (pick.textContent || '').trim().slice(0, 20);
    })()`)
    if (did === 'none') { if (i > 1) return; await sleep(1500); continue }
    await sleep(1500)
  }
}

/** The header exists; now wait for the splash to leave and report both clocks. */
async function settled(page: Page, auth: Auth): Promise<LoadResult> {
  const headerAt = await page.eval<number>('performance.now()')
  let usableAt: number | null = null
  try {
    await page.waitFor(`(() => { const s = document.getElementById('nexow-splash'); return !s || getComputedStyle(s).opacity === '0' || getComputedStyle(s).display === 'none' })()`, 120_000, 'boot splash gone')
    usableAt = await page.eval<number>('performance.now()')
  } catch { /* splash never left — itself a finding */ }
  await clearOverlays(page)
  await detectScope(page)
  return { auth, headerAt, usableAt, navigatedAt: Date.now() }
}

/**
 * The DOM holds EVERY workspace pane's canvases; only the one the user is looking at carries
 * `data-active`. Boxes in other panes are placeholders, so counting/driving them measures nothing.
 * Builds without the marker fall back to the whole document.
 */
let SCOPE = ''
export const inScope = (selector: string) => `${SCOPE}${selector}`
/**
 * Find the canvas the user is looking at: the app's own `data-active` marker when the build has
 * it, else the canvas whose box intersects the viewport (inactive panes are laid out far off
 * screen). Tagged `data-perf-active` so every later selector can be scoped with plain CSS.
 */
export async function detectScope(page: Page) {
  const tagged = await page.eval<boolean>(`(() => {
    for (const c of document.querySelectorAll('[data-perf-active]')) c.removeAttribute('data-perf-active');
    const all = [...document.querySelectorAll('[data-nexow-dashboard-canvas]')];
    const pick = all.find(c => c.getAttribute('data-active') === 'true') || all.find(c => { const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth });
    if (!pick) return false;
    pick.setAttribute('data-perf-active', '');
    return true;
  })()`).catch(() => false)
  SCOPE = tagged ? '[data-perf-active] ' : ''
}

export const initScript = INSTRUMENT

/** PERF_WIDGET_TICK=0 seeds widgets with no timer, to separate the runtime's own per-widget cost
 *  (iframe, bridge, layers) from the widget's work. Default: a 1Hz DOM update, a typical small widget. */
const TICK = process.env.PERF_WIDGET_TICK !== '0'

/** A trivial but real widget module: static text + (optionally) one timer. */
export function widgetCode(i: number): string {
  return `export function render(ctx) {
  const el = document.createElement('div');
  el.style.cssText = 'padding:12px;font:13px sans-serif;height:100%;overflow:hidden';
  el.innerHTML = '<b>Perf widget ${i}</b><div id="v">0</div><div>' + 'lorem ipsum '.repeat(40) + '</div>';
  ctx.mount.appendChild(el);
  ${TICK ? `let n = 0; const v = el.querySelector('#v');
  const t = setInterval(() => { v.textContent = String(++n) }, 1000);
  return () => clearInterval(t);` : ''}
}`
}

/**
 * Create a fresh screen holding `count` widgets via the app's own no-AI builder. Needs the dev
 * server's source-addressable modules; returns false against a production bundle.
 */
export async function seedScreen(page: Page, name: string, count: number): Promise<string | null> {
  const specs = JSON.stringify(Array.from({ length: count }, (_, i) => ({ title: `Perf ${i + 1}`, code: widgetCode(i + 1) })))
  try {
    return await page.eval<string | null>(`(async () => {
      const nuxt = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$nuxt;
      const m = await import('/_nuxt/composables/widgets/useDashboards.ts');
      return await nuxt.runWithContext(async () => (await m.useDashboards().createScreenWithWidgets(${JSON.stringify(name)}, ${specs})) ?? null);
    })()`)
  } catch {
    return null
  }
}

/** Remove a screen seeded by `seedScreen` (best effort). */
export async function removeScreen(page: Page, id: string) {
  await page.eval(`(async () => {
    const nuxt = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$nuxt;
    const m = await import('/_nuxt/composables/widgets/useDashboards.ts');
    await nuxt.runWithContext(() => m.useDashboards().removeDashboard(${JSON.stringify(id)}));
  })()`).catch(() => {})
}

/** Widgets on the active canvas, and how many have a mounted sandbox iframe. */
export const widgetCounts = (page: Page) => page.eval<{ boxes: number, frames: number }>(`({
  boxes: document.querySelectorAll(${JSON.stringify(inScope('[data-widget-id]'))}).length,
  frames: document.querySelectorAll(${JSON.stringify(inScope('[data-widget-id] iframe'))}).length
})`)

/** One display refresh on this machine/browser, measured on a blank page (see `calibrate`). */
let vsyncMs = 16.7

/**
 * Measure the frame cadence of an empty page so "dropped" means "missed a refresh" on whatever
 * this runner is (headless = 60Hz, a headed 120Hz panel = 8.3ms) instead of a hard-coded 33ms.
 */
export async function calibrate(page: Page): Promise<number> {
  await page.goto('data:text/html,<body>calibrate')
  await sleep(600)
  await page.eval('window.__perf.startFrames()')
  await sleep(1500)
  const d = await page.eval<number[]>('window.__perf.stopFrames()')
  vsyncMs = Math.max(8, percentile(d, 50))
  return vsyncMs
}

export interface Gesture {
  name: string
  wallMs: number
  frames: number
  frameP50: number
  frameP95: number
  vsyncMs: number
  frameMax: number
  droppedPct: number
  longTaskMs: number
  longTasks: number
  worstEventMs: number
  /** CDP deltas (seconds / counts) — where the main thread's time went. */
  scriptMs: number
  layoutMs: number
  styleMs: number
  taskMs: number
  layouts: number
  styleRecalcs: number
  nodesDelta: number
  listenersDelta: number
}

const delta = (a: CdpMetrics, b: CdpMetrics, k: string) => (b[k] ?? 0) - (a[k] ?? 0)

/** Run `fn` inside a measurement window: frame sampler + long tasks + event timing + CDP deltas. */
export async function measure(page: Page, name: string, fn: () => Promise<void>, settleMs = 250): Promise<Gesture> {
  await sleep(150)
  const m0 = await page.metrics()
  const t0 = await page.eval<number>('performance.now()')
  await page.eval('window.__perf.startFrames()')
  const wall0 = Date.now()
  await fn()
  await sleep(settleMs)
  const wallMs = Date.now() - wall0
  const deltas = await page.eval<number[]>('window.__perf.stopFrames()')
  const m1 = await page.metrics()
  const { tasks, events } = await page.eval<{ tasks: PerfLongTask[], events: PerfEvent[] }>(
    `({ tasks: window.__perf.longTasks.filter(t => t.start >= ${t0}), events: window.__perf.events.filter(e => e.start >= ${t0}) })`
  )
  const dropped = deltas.filter(d => d > vsyncMs * 1.5).length
  return {
    name,
    wallMs,
    frames: deltas.length,
    frameP50: round(percentile(deltas, 50), 1),
    frameP95: round(percentile(deltas, 95), 1),
    vsyncMs: round(vsyncMs, 1),
    frameMax: round(Math.max(0, ...deltas), 1),
    droppedPct: deltas.length ? round((dropped / deltas.length) * 100, 1) : 0,
    longTaskMs: round(tasks.reduce((a, t) => a + Math.max(0, t.duration - 50), 0)),
    longTasks: tasks.length,
    worstEventMs: round(Math.max(0, ...events.map(e => e.duration))),
    scriptMs: round(delta(m0, m1, 'ScriptDuration') * 1000),
    layoutMs: round(delta(m0, m1, 'LayoutDuration') * 1000),
    styleMs: round(delta(m0, m1, 'RecalcStyleDuration') * 1000),
    taskMs: round(delta(m0, m1, 'TaskDuration') * 1000),
    layouts: delta(m0, m1, 'LayoutCount'),
    styleRecalcs: delta(m0, m1, 'RecalcStyleCount'),
    nodesDelta: delta(m0, m1, 'Nodes'),
    listenersDelta: delta(m0, m1, 'JSEventListeners')
  }
}

/** A smooth pointer drag from (x0,y0) to (x1,y1) in `steps` moves, ~one per frame. */
export async function drag(page: Page, x0: number, y0: number, x1: number, y1: number, steps = 40) {
  await page.mouse('mouseMoved', x0, y0)
  await page.mouse('mousePressed', x0, y0)
  for (let i = 1; i <= steps; i++) {
    await page.mouse('mouseMoved', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps)
    await sleep(16)
  }
  await page.mouse('mouseReleased', x1, y1)
}

export async function rectOf(page: Page, selector: string, index = 0) {
  return page.eval<{ x: number, y: number, w: number, h: number } | null>(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`)
}
