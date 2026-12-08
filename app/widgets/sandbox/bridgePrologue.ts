// SANDBOX_SRCDOC, part 1 of 5: the document shell (CSP meta, base styles) and the opening
// of the classic bridge script — the runaway-rAF guard, the Terminal REPL runtime,
// console/error forwarding, the Stats-tab probes and the first postMessage RPCs (data,
// embed, store, glance, usage). ~/widgets/sandbox concatenates the parts in order.
//
// The template literal below is emitted VERBATIM into the iframe: keep it byte-for-byte,
// and escape any backtick or `${` the emitted code itself needs.

import { REPL_RUNTIME_SRC } from '../replRuntime'
import { SANDBOX_CSP } from './csp'

export const BRIDGE_PROLOGUE_SRC = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"><style>
  html,body{margin:0;height:100%;background:transparent;overflow:hidden}
  #root{width:100%;height:100%}
  *{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,0.35) transparent}
  ::-webkit-scrollbar{width:6px;height:6px}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-thumb{background:rgba(128,128,128,0.35);border-radius:9999px}
  ::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,0.55)}
  ::-webkit-scrollbar-corner{background:transparent}
  :where(:root){
    --nexow-bg:#ffffff;--nexow-text:#171717;--nexow-border:#e5e5e5;--nexow-accent:#2563eb;--nexow-up:#16a34a;--nexow-down:#dc2626;
    --nexow-muted:color-mix(in srgb,var(--nexow-text) 60%,transparent);
    --nexow-surface:color-mix(in srgb,var(--nexow-text) 5%,transparent);
    --nexow-surface-hover:color-mix(in srgb,var(--nexow-text) 10%,transparent);
    --nexow-accent-soft:color-mix(in srgb,var(--nexow-accent) 15%,transparent);
    --nexow-accent-fg:#ffffff;
    --nexow-radius:8px;
    --nexow-font:system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',sans-serif;
    --nexow-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
    accent-color:var(--nexow-accent);
  }
  :where(body){font:14px/1.45 var(--nexow-font);color:var(--nexow-text);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
  :where(*,*::before,*::after){box-sizing:border-box}
  :where(h1,h2,h3,h4){margin:0 0 .5em;line-height:1.25;font-weight:600}
  :where(h1){font-size:1.35em} :where(h2){font-size:1.15em} :where(h3,h4){font-size:1em}
  :where(p){margin:0 0 .5em}
  :where(a){color:var(--nexow-accent);text-decoration:none} :where(a:hover){text-decoration:underline}
  :where(code,pre,kbd){font-family:var(--nexow-mono);font-size:.92em}
  :where(button,input,select,textarea){font:inherit;color:inherit;margin:0}
  :where(button,input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file]),select,textarea){
    border:1px solid var(--nexow-border);border-radius:var(--nexow-radius);background:var(--nexow-surface);
    padding:6px 10px;min-height:32px;outline:none;transition:background-color .15s,border-color .15s,box-shadow .15s}
  :where(button){cursor:pointer;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:6px}
  :where(button:hover:not(:disabled)){background:var(--nexow-surface-hover)}
  :where(button[data-variant=primary]){background:var(--nexow-accent);border-color:var(--nexow-accent);color:var(--nexow-accent-fg)}
  :where(button[data-variant=primary]:hover:not(:disabled)){background:color-mix(in srgb,var(--nexow-accent) 85%,#000)}
  :where(button:disabled,input:disabled,select:disabled,textarea:disabled){opacity:.5;cursor:not-allowed}
  :where(button,input,select,textarea):focus-visible{border-color:var(--nexow-accent);box-shadow:0 0 0 3px var(--nexow-accent-soft)}
  :where(select){-webkit-appearance:none;appearance:none;padding-right:28px;cursor:pointer;
    background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat:no-repeat;background-position:right 10px center}
  :where(select option){background:var(--nexow-bg);color:var(--nexow-text)}
  :where(input,textarea)::placeholder{color:var(--nexow-muted)}
  :where(table){border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
  :where(th,td){padding:6px 8px;text-align:left;border-bottom:1px solid var(--nexow-border)}
  :where(th){font-weight:500;font-size:.85em;color:var(--nexow-muted)}
  :where(hr){border:0;border-top:1px solid var(--nexow-border);margin:8px 0}
  /* nx-* building blocks (documented in the codegen VISUAL STYLE prompt). Zero specificity too. */
  :where(.nx-stack){display:flex;flex-direction:column;gap:8px;min-width:0}
  :where(.nx-row){display:flex;align-items:center;gap:8px;min-width:0}
  :where(.nx-between){justify-content:space-between}
  :where(.nx-wrap){flex-wrap:wrap}
  :where(.nx-grow){flex:1 1 auto;min-width:0;min-height:0}
  :where(.nx-scroll){overflow:auto;min-height:0}
  :where(.nx-pad){padding:12px}
  :where(.nx-card){background:var(--nexow-surface);border:1px solid var(--nexow-border);border-radius:var(--nexow-radius);padding:12px}
  :where(.nx-label){font-size:12px;font-weight:500;color:var(--nexow-muted)}
  :where(.nx-muted){color:var(--nexow-muted)}
  :where(.nx-small){font-size:12px}
  :where(.nx-num){font-variant-numeric:tabular-nums}
  :where(.nx-truncate){overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  :where(.nx-stat){font-size:28px;line-height:1.1;font-weight:600;letter-spacing:-0.02em;font-variant-numeric:tabular-nums}
  :where(.nx-delta){display:inline-flex;align-items:center;gap:2px;padding:2px 6px;border-radius:999px;font-size:12px;font-weight:500;font-variant-numeric:tabular-nums;background:var(--nexow-surface)}
  :where(.nx-delta.up){color:var(--nexow-up);background:color-mix(in srgb,var(--nexow-up) 14%,transparent)}
  :where(.nx-delta.down){color:var(--nexow-down);background:color-mix(in srgb,var(--nexow-down) 14%,transparent)}
  :where(.nx-chip){display:inline-flex;align-items:center;gap:4px;padding:2px 10px;min-height:24px;border-radius:999px;font-size:12px;font-weight:500;border:1px solid var(--nexow-border);background:transparent;color:inherit}
  :where(.nx-chip[aria-pressed=true],.nx-chip.active){background:var(--nexow-accent-soft);border-color:transparent;color:var(--nexow-accent)}
  :where(.nx-list){display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
  :where(.nx-list>*){display:flex;align-items:center;gap:8px;padding:8px 4px;border-bottom:1px solid var(--nexow-border);min-width:0}
  :where(.nx-list>*:last-child){border-bottom:0}
  :where(.nx-empty){display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;height:100%;padding:16px;text-align:center;color:var(--nexow-muted)}
  :where(.nx-skeleton){border-radius:var(--nexow-radius);min-height:12px;background:linear-gradient(90deg,var(--nexow-surface) 25%,var(--nexow-surface-hover) 50%,var(--nexow-surface) 75%);background-size:200% 100%;animation:nx-shimmer 1.2s ease-in-out infinite}
  @keyframes nx-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
  @media (prefers-reduced-motion:reduce){:where(.nx-skeleton){animation:none}}
  :root[data-nexow-skeleton=static] .nx-skeleton{animation:none}
</style></head><body><div id="root"></div>
<script>
/* A CLASSIC script, deliberately — not type="module".
 *
 * An import map may only be registered BEFORE the first module load is triggered, and a
 * module script triggers one at parse time. As a classic script this document has loaded
 * no module by the time 'init' arrives, so the map can be appended then. Verified: with a
 * module bridge Firefox rejects the late map outright ("bare specifier … was not remapped
 * to anything") while Chrome accepts it, so this is the difference between multi-file
 * widgets working everywhere and working only in Chrome.
 *
 * The IIFE is load-bearing, not cosmetic. A bare classic script would hang 'pending',
 * 'subs', 'cleanups', 'buildWidgetCtx' and the rest off the global object, where widget
 * code and the Terminal REPL could read and overwrite them — undoing exactly what the
 * indirect-eval-in-global-scope note below protects. 'use strict' restores what a module
 * gave for free. Nothing here uses top-level await or static import, which is what makes
 * the conversion possible at all.
 */
(function(){
'use strict';
const pending = new Map(); let reqSeq = 0;
const subs = new Map(); let subSeq = 0;
let cleanups = [];
// Runaway-rAF guard. Sandboxed srcdoc iframes run ON THE HOST PAGE'S main
// thread, so a widget whose animation accidentally schedules requestAnimationFrame
// MORE THAN ONCE per frame (the classic: loop() re-arms itself AND an early-return
// branch inside it re-arms too) doubles its callback count every frame — 2^n growth
// that within seconds turns each animation frame into a multi-second task and takes
// the WHOLE app to "Page Unresponsive", not just this widget. Cap the number of
// callbacks that may be pending at once: legitimate widgets keep a handful of loops
// (one per animated surface); past the cap the extra registrations are dropped and
// the Logs tab says so once, so the animation degrades instead of the app dying.
// It ALSO parks animation entirely while the host says the widget is off-screen
// ('data:pause'): a hidden game loop burning CPU frames nobody can see was a large
// share of the main-thread cost of keeping non-active screens mounted. Parked
// callbacks replay on 'data:resume', so loops pick back up where they left off.
var setRafPaused = function(){};
// The same parking for a HELD frame (see setFrameHeld below). Kept apart from the pause
// flag so a widget both paused and held only replays its frames once both are lifted.
var setRafHeld = function(){};
// Reassigned inside the rAF IIFE (same pattern as setRafPaused) so perfReply below can
// read the accumulator without hanging it off the global object.
var perfSnapshot = function(){ return null; };
(function(){
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const MAX_PENDING_RAF = 32;
  const live = new Set();
  const parked = [];
  let parkSeq = 0;
  let rafPaused = false;
  let rafHeld = false;
  let warned = false;
  function overBudget(){
    if (live.size + parked.length < MAX_PENDING_RAF) return false;
    if (!warned) {
      warned = true;
      console.warn('Runaway requestAnimationFrame loop throttled: this widget scheduled more than ' + MAX_PENDING_RAF + ' pending frame callbacks. Check that each animation loop re-arms itself exactly once per frame.');
    }
    return true;
  }
  // Frame-cost watchdog. Chrome does not attribute a long task to the iframe that
  // caused it (every one reports containerType 'window'), so the host cannot tell
  // WHICH widget is making the page stutter — but the widget can time itself. A
  // frame callback over BUDGET_MS is a frame the host could not have painted in
  // time; enough of them in a row and we say so once, in the widget's own Logs,
  // where the author (and the pre-publish smoke test) will find it.
  const SLOW_FRAME_MS = 50;
  const SLOW_FRAME_STREAK = 30;
  let slowStreak = 0;
  let perfWarned = false;
  // Rolling frame-cost accumulator for the Stats tab: snapshot-and-reset on each
  // 'perf:request', so a sample is a delta over exactly the window the host asked for.
  const perf = { rafMs: 0, frames: 0, maxMs: 0, since: performance.now() };
  perfSnapshot = function(){
    const now = performance.now();
    const s = { winMs: now - perf.since, rafMs: perf.rafMs, rafFrames: perf.frames, rafMaxMs: perf.maxMs, paused: rafPaused };
    perf.rafMs = 0; perf.frames = 0; perf.maxMs = 0; perf.since = now;
    return s;
  };
  function timed(cb){
    return function(t){
      const started = performance.now();
      try { cb(t); }
      finally {
        const cost = performance.now() - started;
        perf.rafMs += cost; perf.frames++; if (cost > perf.maxMs) perf.maxMs = cost;
        if (cost > SLOW_FRAME_MS) {
          slowStreak++;
          if (slowStreak >= SLOW_FRAME_STREAK && !perfWarned) {
            perfWarned = true;
            console.warn('Slow animation frames: this widget spent over ' + SLOW_FRAME_MS + 'ms per frame for ' + SLOW_FRAME_STREAK + ' frames in a row (last ' + Math.round(cost) + 'ms). It will make the page stutter for anyone running it — do less work per frame, or draw less often.');
          }
        } else {
          slowStreak = 0;
        }
      }
    };
  }
  window.requestAnimationFrame = function(cb){
    if (overBudget()) return 0;
    if (rafPaused || rafHeld) {
      // Negative ids so cancelAnimationFrame can tell a parked callback from a
      // native one without a lookup table.
      const pid = -(++parkSeq);
      parked.push({ pid, cb });
      return pid;
    }
    const timedCb = timed(cb);
    const id = nativeRaf(function(t){ live.delete(id); timedCb(t); });
    live.add(id);
    return id;
  };
  window.cancelAnimationFrame = function(id){
    if (id < 0) {
      const i = parked.findIndex((p) => p.pid === id);
      if (i >= 0) parked.splice(i, 1);
      return;
    }
    live.delete(id);
    nativeCancel(id);
  };
  function replayParked(){
    if (rafPaused || rafHeld) return;
    const batch = parked.splice(0);
    batch.forEach((e) => { window.requestAnimationFrame(e.cb); });
  }
  setRafPaused = function(p){ rafPaused = !!p; replayParked(); };
  setRafHeld = function(h){ rafHeld = !!h; replayParked(); };
})();
// HELD ('frame:hold' / 'frame:release'). The host mounts some widgets AHEAD of being
// seen — the vertical feed's next slides — so that their data is already in when the
// reader lands on them. Until then the frame must not cost what a visible widget
// costs: animation frames park (as for a pause), a repeating timer fires at most once
// a second, and nothing makes a sound. Nor may it reach OUT of the frame: a
// scrollIntoView() or focus() inside a frame scrolls the host page to it, so a widget
// doing that at boot pulled the reader one slide ahead; both wait for the release.
// Unlike 'data:pause' the WIDGET IS NOT TOLD:
// ctx.paused stays false and no onPause/onResume fires, so its first fetches and
// subscriptions go out now, and 'frame:release' brings it on screen without the
// refetch an onResume would trigger.
var setFrameHeld = function(){};
(function(){
  const HELD_INTERVAL_MS = 1000;
  let held = false;
  const nativeSetInterval = window.setInterval.bind(window);
  window.setInterval = function(fn, ms){
    if (typeof fn !== 'function') return nativeSetInterval.apply(null, arguments);
    const args = Array.prototype.slice.call(arguments, 2);
    let last = 0;
    return nativeSetInterval(function(){
      if (held) {
        const now = Date.now();
        if (now - last < HELD_INTERVAL_MS) return;
        last = now;
      }
      return fn.apply(this, args);
    }, ms);
  };
  // Sound: media that would play audibly waits for the release, and so does an
  // AudioContext — kept suspended, its resume() deferred.
  const waitingMedia = new Set();
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function(){
    if (held && !this.muted) { waitingMedia.add(this); return Promise.resolve(); }
    return nativePlay.apply(this, arguments);
  };
  // An autoplay element never calls play(); catch it as it starts (media events do not
  // bubble, but they do go through the capture phase).
  document.addEventListener('play', (e) => {
    const el = e.target;
    if (!held || !el || el.muted || typeof el.pause !== 'function') return;
    el.pause(); waitingMedia.add(el);
  }, true);
  const contexts = new Set();
  const heldContexts = new Set();
  let nativeResume = null;
  function holdContext(ac){
    if (ac.state === 'closed') return;
    heldContexts.add(ac);
    if (ac.state === 'running') { try { const p = ac.suspend(); if (p && p.catch) p.catch(() => {}); } catch(e){} }
  }
  ['AudioContext', 'webkitAudioContext'].forEach((name) => {
    const Native = window[name];
    if (typeof Native !== 'function') return;
    if (!nativeResume && Native.prototype && typeof Native.prototype.resume === 'function') {
      nativeResume = Native.prototype.resume;
      Native.prototype.resume = function(){
        if (held) { heldContexts.add(this); return Promise.resolve(); }
        return nativeResume.apply(this, arguments);
      };
    }
    const Wrapped = function(){
      const ac = Reflect.construct(Native, arguments, new.target || Wrapped);
      contexts.add(ac);
      try { ac.addEventListener('statechange', () => { if (ac.state === 'closed') { contexts.delete(ac); heldContexts.delete(ac); } }); } catch(e){}
      if (held) holdContext(ac);
      return ac;
    };
    Wrapped.prototype = Native.prototype;
    Object.setPrototypeOf(Wrapped, Native);
    window[name] = Wrapped;
  });
  // Reaching out of the frame: the last scrollIntoView per element, and the last focus.
  const waitingScroll = new Map();
  let waitingFocus = null;
  const nativeScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function(){
    if (held) { waitingScroll.set(this, arguments); return; }
    return nativeScrollIntoView.apply(this, arguments);
  };
  const nativeScrollIfNeeded = Element.prototype.scrollIntoViewIfNeeded;
  if (typeof nativeScrollIfNeeded === 'function') {
    Element.prototype.scrollIntoViewIfNeeded = function(){
      if (held) { waitingScroll.set(this, [{ block: 'nearest', inline: 'nearest' }]); return; }
      return nativeScrollIfNeeded.apply(this, arguments);
    };
  }
  const nativeFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function(){
    if (held) { waitingFocus = { el: this, args: arguments }; return; }
    return nativeFocus.apply(this, arguments);
  };
  setFrameHeld = function(h){
    h = !!h;
    if (h === held) return;
    held = h;
    setRafHeld(h);
    if (held) {
      document.querySelectorAll('audio,video').forEach((el) => { if (!el.paused && !el.muted) { el.pause(); waitingMedia.add(el); } });
      contexts.forEach(holdContext);
      return;
    }
    waitingMedia.forEach((el) => { try { const p = nativePlay.call(el); if (p && p.catch) p.catch(() => {}); } catch(e){} });
    waitingMedia.clear();
    if (nativeResume) heldContexts.forEach((ac) => { try { const p = nativeResume.call(ac); if (p && p.catch) p.catch(() => {}); } catch(e){} });
    heldContexts.clear();
    waitingScroll.forEach((args, el) => { if (el.isConnected) { try { nativeScrollIntoView.apply(el, args); } catch(e){} } });
    waitingScroll.clear();
    const f = waitingFocus; waitingFocus = null;
    if (f && f.el.isConnected) { try { nativeFocus.apply(f.el, f.args); } catch(e){} }
  };
})();
${REPL_RUNTIME_SRC}
// Forward console output + uncaught errors to the host so it can show a log view.
// Non-strings go through the Terminal's inspector (see replRuntime.ts):
// JSON.stringify used to print {} for a class instance, undefined for a
// function, and [object Object] for anything cyclic. Strings still pass through
// untouched and an Error still yields its stack, so the marker matching in
// smokeTest.ts is unaffected.
function fmt(a){ return typeof a === 'string' ? a : inspect(a); }
function sendLog(level, args){ try { parent.postMessage({ __nexow:true, type:'log', level, message: Array.prototype.map.call(args, fmt).join(' ') }, '*'); } catch(e){} }
['log','info','debug','warn','error'].forEach((name) => {
  const orig = console[name] ? console[name].bind(console) : function(){};
  console[name] = function(){ sendLog(name === 'warn' || name === 'error' ? name : 'log', arguments); orig.apply(null, arguments); };
});
window.addEventListener('error', (e) => { sendLog('error', [e.message + (e.filename ? ' (' + e.filename + ':' + e.lineno + ')' : '')]); });
window.addEventListener('unhandledrejection', (e) => { sendLog('error', ['Unhandled rejection: ' + fmt(e.reason)]); });
// A blocked resource (a raw external <img>/<video> src, a disallowed import() host, a
// direct fetch()) is a BROWSER-level CSP violation, not a thrown error — 'error' and
// 'unhandledrejection' above never see it, so it used to be completely invisible: the
// widget just rendered broken with nothing in the Logs tab to explain why. This
// forwards every violation as a log entry, with a one-line hint at the ctx capability
// that actually works for that directive.
var CSP_HINTS = {
  'img-src': ' — wrap an external image URL with ctx.image(url)',
  'media-src': ' — wrap an external video URL with ctx.video(url), an audio URL with ctx.audio(url)',
  'connect-src': ' — a widget may only fetch from this app\\'s own origin (ctx.image/ctx.video/ctx.audio/ctx.map URLs), a blob: URL from ctx.data.asset(), or a module CDN; for any other endpoint use ctx.data.http({ url }) or a connected venue',
  'script-src': ' — only import() from an allowed CDN is supported (esm.sh, cdn.jsdelivr.net, unpkg.com, cdn.skypack.dev, ga.jspm.io, esm.run)',
  'font-src': ' — only data: URLs or fonts.gstatic.com are allowed'
};
window.addEventListener('securitypolicyviolation', (e) => {
  var directive = e.effectiveDirective || e.violatedDirective || '';
  var hint = CSP_HINTS[directive] || '';
  sendLog('error', ['Blocked by the sandbox security policy (' + directive + '): ' + (e.blockedURI || 'inline') + hint]);
});
// Event-loop lag probe for the Stats tab. A widget that burns CPU outside rAF
// (timers, promise chains, heavy handlers) delays this interval past its due time;
// the average overshoot per tick is reported as loopLagMs. The main thread is SHARED
// with the host page, so this is congestion the widget experiences, not work it is
// proven to have caused — the UI labels it that way.
var loopLag = { total: 0, n: 0 };
(function(){
  var LAG_EVERY_MS = 2000;
  var expected = performance.now() + LAG_EVERY_MS;
  setInterval(function(){
    var now = performance.now();
    var over = now - expected;
    loopLag.total += over > 0 ? over : 0;
    loopLag.n++;
    expected = now + LAG_EVERY_MS;
  }, LAG_EVERY_MS);
})();
// Resource loads (proxied images / media / map tiles, CDN imports). transferSize
// reads 0 from this opaque origin without timing-allow-origin, so only count and
// duration are collected — bytes for the data RPCs are measured host-side instead.
var resStats = { count: 0, ms: 0 };
try {
  new PerformanceObserver(function(list){
    var entries = list.getEntries();
    for (var i = 0; i < entries.length; i++){ resStats.count++; resStats.ms += entries[i].duration || 0; }
  }).observe({ entryTypes: ['resource'] });
} catch(e){}
// [r,g,b,a] (0-255, alpha 0-1) from a computed colour: rgb()/rgba(), color(srgb …)
// (what color-mix() computes to) or #hex. Anything else (oklch, lab…) → null, skipped.
function parseColor(v){
  if (!v) return null;
  if (v.charAt(0) === '#'){
    var h = v.slice(1); if (h.length === 3) h = h.replace(/./g, '$&$&');
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16), parseInt(h.slice(4,6),16), 1];
  }
  var m = v.match(/-?[\\d.]+/g); if (!m || m.length < 3) return null;
  var srgb = v.indexOf('color(srgb') === 0, k = srgb ? 255 : 1;
  if (!srgb && v.indexOf('rgb') !== 0) return null;
  return [m[0]*k, m[1]*k, m[2]*k, m[3] === undefined ? 1 : +m[3]];
}
function luminance(c){
  var f = function(x){ x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}
function contrast(a, b){ var x = luminance(a), y = luminance(b); return (Math.max(x,y) + 0.05) / (Math.min(x,y) + 0.05); }
function perfReply(reqId, audit){
  var s = perfSnapshot() || {};
  s.loopLagMs = loopLag.n ? loopLag.total / loopLag.n : 0; loopLag.total = 0; loopLag.n = 0;
  // usedJSHeapSize is Chromium-only and RENDERER-WIDE (every widget shares the host
  // page's renderer) — the host charts it as app-wide memory, never per-widget.
  s.heapBytes = (performance.memory && performance.memory.usedJSHeapSize) || null;
  s.domNodes = document.getElementsByTagName('*').length;
  if (audit) {
  var healthRoot = document.getElementById('root');
  var healthCandidates = healthRoot ? Array.from(healthRoot.querySelectorAll('*')).slice(0, 500) : [];
  s.rendered = !!(healthRoot && healthCandidates.some(function(el){
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var c = getComputedStyle(el);
    if (c.visibility === 'hidden' || c.opacity === '0') return false;
    return el.innerText && el.innerText.trim() || /^(CANVAS|SVG|IMG|VIDEO|IFRAME|INPUT|BUTTON)$/.test(el.tagName) ||
      c.backgroundImage !== 'none' || c.backgroundColor !== 'rgba(0, 0, 0, 0)';
  }));
  s.horizontalOverflow = !!(healthRoot && healthRoot.scrollWidth > healthRoot.clientWidth + 2);
  s.smallTargets = healthCandidates.filter(function(el){
    if (!el.matches('button,input,select,a[href],[role="button"]')) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24);
  }).length;
  // Off-theme evidence, measured rather than guessed from source: text the user can
  // barely read against what is actually behind it, and a full-bleed page painted the
  // opposite brightness of the theme (a white sheet in dark mode).
  var themeBg = parseColor(getComputedStyle(document.documentElement).getPropertyValue('--nexow-bg').trim()) || [255,255,255,1];
  var behind = function(el){
    for (var n = el; n && n !== document.documentElement; n = n.parentElement){
      var b = parseColor(getComputedStyle(n).backgroundColor);
      if (b && b[3] >= 0.5) return b;
    }
    return themeBg;
  };
  var textElements = healthCandidates.filter(function(el){
    var hasText = false;
    for (var k = 0; k < el.childNodes.length; k++){ var t = el.childNodes[k]; if (t.nodeType === 3 && t.textContent.trim()) { hasText = true; break; } }
    if (!hasText) return false;
    var r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false;
    var c = getComputedStyle(el); return c.visibility !== 'hidden' && +c.opacity >= 0.3;
  });
  // Chart labels (svg) are small by nature; words and numbers in the page are not.
  s.tinyText = textElements.filter(function(el){ return !el.closest('svg,sup,sub') && parseFloat(getComputedStyle(el).fontSize) < 11; }).length;
  s.lowContrast = textElements.filter(function(el){
    var c = getComputedStyle(el);
    var fg = parseColor(c.color); if (!fg || fg[3] < 0.3) return false;
    return contrast(fg, behind(el)) < 3;
  }).length;
  var rootRect = healthRoot ? healthRoot.getBoundingClientRect() : null;
  var rootArea = rootRect ? rootRect.width * rootRect.height : 0;
  s.offThemeBg = !!(rootArea && [healthRoot].concat(healthCandidates.slice(0, 50)).some(function(el){
    var r = el.getBoundingClientRect(); if (r.width * r.height < rootArea * 0.8) return false;
    var b = parseColor(getComputedStyle(el).backgroundColor);
    return !!b && b[3] >= 0.9 && Math.abs(luminance(b) - luminance(themeBg)) > 0.5;
  }));

  }
  try { s.stateBytes = JSON.stringify(widgetState).length; } catch(err){ s.stateBytes = 0; }
  s.resCount = resStats.count; s.resMs = resStats.ms; resStats.count = 0; resStats.ms = 0;
  parent.postMessage({ __nexow:true, type:'perf:result', reqId: reqId, sample: s }, '*');
}
function request(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'data:request', reqId, method, params }, '*');
  });
}
// Every embed rung is bounded on the host side (the framing check, the server
// render and the remote browser each carry their own timeout), so a reply that
// never comes is a HOST bug — a dropped postMessage, a torn-down iframe, a
// rejected settle. The widget can't see any of that; all it can do is wait, and
// the "Loading embed…" placeholder every embed starter paints first then becomes
// permanent. Bound the wait instead: a widget that says what went wrong can be
// retried and reported, one that spins forever can only be deleted.
var EMBED_TIMEOUT_MS = 45000;
function embedRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    setTimeout(function(){
      if (!pending.has(reqId)) return;
      pending.delete(reqId);
      sendLog('error', ['ctx.embed.' + method + ' got no answer from the host after ' + (EMBED_TIMEOUT_MS / 1000) + 's']);
      reject(new Error('The embed did not respond. Try again, or open the site in a browser tab.'));
    }, EMBED_TIMEOUT_MS);
    parent.postMessage({ __nexow:true, type:'embed:request', reqId, method, params }, '*');
  });
}
// Durable per-widget key/value items. Each put/delete is journalled and synced
// per key, independently of the small settings blob held by setState.
function storeRequest(method, key, value){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'store:request', reqId, method, key, value }, '*');
  });
}
const store = {
  put: (key, value) => storeRequest('put', key, value),
  get: (key) => storeRequest('get', key),
  list: () => storeRequest('list'),
  delete: (key) => storeRequest('delete', key)
};
// ctx.glance.set / ctx.glance.clear — the summary the native home screen widgets draw (see
// app/native/glanceContract.ts). Same postMessage-RPC shape as store: the host
// validates the payload (a bad one rejects HERE, so the author sees why), then
// coalesces rapid calls and stores the last one for the widget's owner only.
function glanceRequest(method, payload){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'glance:request', reqId, method, payload }, '*');
  });
}
const glance = {
  set: (payload) => glanceRequest('set', payload),
  clear: () => glanceRequest('clear')
};
// ctx.usage — cross-player data for a PUBLISHED widget (the leaderboard channel).
// Same postMessage-RPC shape as store above; the host resolves 'record'/'list'
// against the widget's lineage id, which this document never sees directly.
function usageRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'usage:request', reqId, method, params }, '*');
  });
}
const usage = {
  record: (data) => usageRequest('record', data),
  list: (opts) => usageRequest('list', opts || {})
};
`
