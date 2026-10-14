// Attribution: WHERE did the main thread's time go during a window?
//
// Two cheap probes the idle/gesture scenarios attach to their findings so a red number comes
// with a lead instead of just a grade:
//   - a sampling CPU profile folded into the top self-time sources (by file, then by function)
//   - a census of running CSS/Web animations (the known idle-cost culprit in this app)

import { Page } from './cdp'

export interface HotSpot { where: string, ms: number, pct: number }
export interface Profiled { totalMs: number, byFile: HotSpot[], byFunction: HotSpot[], /** time charged to the nearest app-owned (non-node_modules) frame on each sample's stack */ byOwner: HotSpot[] }

interface ProfileNode { id: number, children?: number[], callFrame: { functionName: string, url: string, lineNumber: number } }
interface CpuProfile { nodes: ProfileNode[], samples: number[], timeDeltas: number[] }

const tidy = (url: string) => {
  if (!url) return '(native/idle)'
  return url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '').replace(/^\/_nuxt\//, '').slice(-70)
}

/** Run `fn` under the sampling profiler and fold the samples. Idle samples are dropped. */
export async function profiled(page: Page, fn: () => Promise<void>, top = 6): Promise<Profiled> {
  // A previous window that timed out can leave the profiler running; reset so this one starts clean.
  await page.send('Profiler.stop').catch(() => {})
  await page.send('Profiler.disable').catch(() => {})
  await page.send('Profiler.enable')
  await page.send('Profiler.setSamplingInterval', { interval: 500 })
  await page.send('Profiler.start')
  await fn()
  const { profile } = await page.send<{ profile: CpuProfile }>('Profiler.stop')
  const byId = new Map(profile.nodes.map(n => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const owner = new Map<string, number>()
  // Vue/Nuxt UI frames are never the answer — the answer is which of OUR components or
  // composables asked for them. Walk up to the nearest frame that is app code.
  const ownerOf = (id: number): string => {
    for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
      const f = byId.get(cur)?.callFrame
      if (f && f.url && !f.url.includes('node_modules') && !f.url.includes('/.vite/') && /\/(_nuxt|app|server)\//.test(f.url)) {
        return `${f.functionName || '(anonymous)'} ${tidy(f.url)}:${f.lineNumber + 1}`
      }
    }
    return '(no app frame)'
  }
  const file = new Map<string, number>(), fnc = new Map<string, number>()
  let total = 0
  profile.samples.forEach((id, i) => {
    const node = byId.get(id)
    const dt = (profile.timeDeltas[i] ?? 0) / 1000
    const name = node?.callFrame.functionName
    if (!node || name === '(idle)' || name === '(program)') return
    total += dt
    const f = tidy(node.callFrame.url)
    const o = ownerOf(id)
    owner.set(o, (owner.get(o) ?? 0) + dt)
    file.set(f, (file.get(f) ?? 0) + dt)
    const k = `${name || '(anonymous)'} ${f}:${node.callFrame.lineNumber + 1}`
    fnc.set(k, (fnc.get(k) ?? 0) + dt)
  })
  const fold = (m: Map<string, number>): HotSpot[] =>
    [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)
      .map(([where, ms]) => ({ where, ms: Math.round(ms), pct: total ? Math.round((ms / total) * 100) : 0 }))
  return { totalMs: Math.round(total), byFile: fold(file), byFunction: fold(fnc), byOwner: fold(owner) }
}

export interface AnimationCensus {
  running: number
  infinite: number
  byName: { name: string, count: number }[]
  /** Running infinite animations that animate a property the compositor cannot run alone
   *  (anything but transform/opacity/filter): each one repaints on the MAIN thread every frame. */
  mainThread: { name: string, count: number, props: string[], sample: string }[]
}

/** Every animation the document is running right now, grouped by keyframes/transition name. */
export function animationCensus(page: Page): Promise<AnimationCensus> {
  return page.eval<AnimationCensus>(`(() => {
    const SAFE = new Set(['transform', 'opacity', 'filter', 'backdropFilter', 'translate', 'rotate', 'scale', 'offset', 'composite', 'easing', 'offset', 'computedOffset']);
    // An animation inside a dormant panel (content-visibility: hidden) still REPORTS 'running' —
    // its style is not recomputed while skipped — but computed animation-play-state is paused and
    // nothing renders. Counting it would blame closed panels for cost they do not have.
    const all = document.getAnimations().filter(a => a.playState === 'running' && !(a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.chrome-panel-dormant')));
    const by = {}, main = {};
    let infinite = 0;
    for (const a of all) {
      const n = a.animationName || a.transitionProperty || a.constructor.name;
      by[n] = (by[n] || 0) + 1;
      const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
      if (!(t && t.iterations === Infinity)) continue;
      infinite++;
      const props = new Set();
      try { for (const k of a.effect.getKeyframes()) for (const p of Object.keys(k)) if (!SAFE.has(p)) props.add(p) } catch {}
      if (!props.size) continue;
      const el = a.effect.target;
      const m = main[n] || (main[n] = { name: n, count: 0, props: [...props], sample: el ? el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') : '?' });
      m.count++;
    }
    return {
      running: all.length, infinite,
      byName: Object.entries(by).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 8),
      mainThread: Object.values(main).sort((a, b) => b.count - a.count).slice(0, 8)
    };
  })()`)
}

export interface AnimationCost { name: string, count: number, savedPct: number }

/**
 * Ablation: pause each running infinite animation (by keyframes name) in turn and see how much
 * main-thread time an idle window loses. Names the animations that actually cost something,
 * which a census alone cannot — a compositor-only spin is free, a repainting one is not.
 */
export async function animationCost(page: Page, names: string[], windowMs = 2000): Promise<{ baselineMs: number, costs: AnimationCost[] }> {
  const busy = async () => {
    const a = await page.metrics()
    await new Promise(r => setTimeout(r, windowMs))
    const b = await page.metrics()
    return (b.TaskDuration - a.TaskDuration) * 1000
  }
  const toggle = (name: string, pause: boolean) => page.eval<number>(`(() => {
    let n = 0;
    for (const a of document.getAnimations()) {
      if ((a.animationName || a.transitionProperty) !== ${JSON.stringify(name)}) continue;
      ${pause ? "a.pause()" : "a.play()"}; n++;
    }
    return n;
  })()`)
  const baseline = await busy()
  const costs: AnimationCost[] = []
  for (const name of names) {
    const count = await toggle(name, true)
    const without = await busy()
    await toggle(name, false)
    costs.push({ name, count, savedPct: baseline > 0 ? Math.round(((baseline - without) / baseline) * 100) : 0 })
  }
  return { baselineMs: Math.round(baseline), costs: costs.sort((a, b) => b.savedPct - a.savedPct) }
}

export interface TraceSlice { name: string, ms: number, pct: number }

interface TraceEvent { ph: string, name: string, ts: number, dur?: number, pid: number, tid: number, args?: any }

/**
 * Where the main thread's time goes when it is NOT running our JS: a browser trace of `fn`,
 * folded into SELF time per event name (UpdateLayoutTree, Paint, Layerize, Commit, GC, …).
 * `profiled` cannot see this — the sampling profiler only knows about script.
 */
export async function traced(page: Page, fn: () => Promise<void>, top = 8): Promise<{ busyMs: number, slices: TraceSlice[], calls: TraceSlice[] }> {
  const events: TraceEvent[] = []
  const onData = (p: { value: TraceEvent[] }) => { events.push(...p.value) }
  page.browser.cdp.on('Tracing.dataCollected', onData)
  // A window that died mid-trace leaves tracing on; end it first (ignore "not started").
  await page.send('Tracing.end').catch(() => {})
  const done = new Promise<void>(res => page.browser.cdp.on('Tracing.tracingComplete', () => res()))
  await page.send('Tracing.start', { transferMode: 'ReportEvents', categories: 'devtools.timeline,disabled-by-default-devtools.timeline' })
  await fn()
  await page.send('Tracing.end')
  await done

  // Main thread of the page's renderer: the thread that emitted the most RunTask events.
  const mainThreads = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`))
  const runTasks = events.filter(e => e.ph === 'X' && e.name === 'RunTask' && mainThreads.has(`${e.pid}:${e.tid}`))
  const tally = new Map<string, number>()
  for (const e of runTasks) tally.set(`${e.pid}:${e.tid}`, (tally.get(`${e.pid}:${e.tid}`) ?? 0) + (e.dur ?? 0))
  const main = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  const mine = events.filter(e => e.ph === 'X' && e.dur !== undefined && `${e.pid}:${e.tid}` === main).sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0))

  // Self time via a nesting stack: an event's own time is its duration minus its children's.
  const self = new Map<string, number>()
  const stack: { end: number, name: string, childMs: number, dur: number }[] = []
  const close = () => {
    const top = stack.pop()!
    self.set(top.name, (self.get(top.name) ?? 0) + Math.max(0, top.dur - top.childMs))
    if (stack.length) stack[stack.length - 1]!.childMs += top.dur
  }
  for (const e of mine) {
    while (stack.length && stack[stack.length - 1]!.end <= e.ts) close()
    stack.push({ end: e.ts + (e.dur ?? 0), name: e.name, childMs: 0, dur: e.dur ?? 0 })
  }
  while (stack.length) close()

  self.delete('RunTask')
  const total = [...self.values()].reduce((a, b) => a + b, 0)
  const slices = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)
    .map(([name, us]) => ({ name, ms: Math.round(us / 1000), pct: total ? Math.round((us / total) * 100) : 0 }))
  // Script entry points: which functions the timers/handlers actually ran (inclusive time).
  const calls = new Map<string, number>()
  for (const e of mine) {
    if (e.name !== 'FunctionCall' && e.name !== 'EvaluateScript') continue
    const d = e.args?.data ?? {}
    const where = `${d.functionName || '(anonymous)'} ${tidy(d.url || '')}${d.lineNumber ? ':' + d.lineNumber : ''}`.trim()
    calls.set(where, (calls.get(where) ?? 0) + (e.dur ?? 0))
  }
  const callTotal = [...calls.values()].reduce((a, b) => a + b, 0)
  return {
    busyMs: Math.round(total / 1000),
    slices,
    calls: [...calls.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)
      .map(([name, us]) => ({ name, ms: Math.round(us / 1000), pct: callTotal ? Math.round((us / callTotal) * 100) : 0 }))
  }
}
