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
