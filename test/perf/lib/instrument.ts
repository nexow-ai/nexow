// In-page instrumentation, installed before any app script runs.
//
// Things that only exist as events (long tasks, LCP, CLS, INP-style event timing, frame
// deltas) cannot be read back afterwards, so they are observed from the first byte and the
// harness reads `window.__perf` whenever it wants a window.

export const INSTRUMENT = `
(() => {
  if (window.__perf) return;
  // Cookie consent gates the boot splash; without it every measurement is of a splash that never
  // leaves. Consent is not what is being measured, so pre-grant it.
  try { if (!localStorage.getItem('nexow-cookie-consent')) localStorage.setItem('nexow-cookie-consent', '1') } catch {}
  const P = window.__perf = {
    longTasks: [], cls: 0, lcp: 0, fcp: 0, events: [], bootTrace: null, bootAt: null,
    frames: null, errors: [], shifts: []
  };
  const obs = (type, fn, extra) => { try { new PerformanceObserver(fn).observe({ type, buffered: true, ...extra }) } catch {} };
  obs('longtask', l => { for (const e of l.getEntries()) P.longTasks.push({ start: e.startTime, duration: e.duration }) });
  obs('paint', l => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') P.fcp = e.startTime });
  obs('largest-contentful-paint', l => { const es = l.getEntries(); P.lcp = es[es.length - 1].startTime });
  // Keep WHAT moved, not just how much: the biggest shifts with their source nodes and rects.
  P.shifts = [];
  const desc = (n) => { try { if (!n || !n.tagName) return '?'; const c = typeof n.className === 'string' ? n.className.trim().split(/\\s+/).slice(0, 3).join('.') : ''; return n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (c ? '.' + c : '') + (n.dataset && n.dataset.widgetId ? '[widget]' : '') } catch { return '?' } };
  const rc = (r) => r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null;
  obs('layout-shift', l => {
    for (const e of l.getEntries()) {
      if (e.hadRecentInput) continue;
      P.cls += e.value;
      P.shifts.push({ at: Math.round(e.startTime), value: +e.value.toFixed(4), sources: (e.sources || []).slice(0, 3).map(s => ({ node: desc(s.node), from: rc(s.previousRect), to: rc(s.currentRect) })) });
      if (P.shifts.length > 60) { P.shifts.sort((a, b) => b.value - a.value); P.shifts.length = 30 }
    }
  });
  // Event Timing is what INP is built from: input → next paint. 16ms floor keeps the list short.
  obs('event', l => { for (const e of l.getEntries()) P.events.push({ name: e.name, start: e.startTime, duration: e.duration, delay: e.processingStart - e.startTime }) }, { durationThreshold: 16 });
  // The app prints one boot breakdown line (app/sync/bootTrace.ts) — the only thing that can say
  // WHICH part of a slow start was slow.
  const info = console.info.bind(console);
  console.info = (...a) => {
    const s = a.map(String).join(' ');
    if (s.includes('[nexow] boot') && !P.bootTrace) { P.bootTrace = s; P.bootAt = performance.now() }
    return info(...a);
  };
  // Frame sampler: rAF deltas while a window is open. A dropped frame is the user-visible jank.
  P.startFrames = () => {
    const f = P.frames = { deltas: [], running: true, last: performance.now() };
    const tick = (t) => {
      if (!f.running) return;
      f.deltas.push(t - f.last); f.last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  P.stopFrames = () => { const f = P.frames; if (f) f.running = false; return f ? f.deltas.slice(1) : [] };
})();
`

export interface PerfLongTask { start: number, duration: number }
export interface PerfEvent { name: string, start: number, duration: number, delay: number }
