// SANDBOX_SRCDOC, part 4 of 5: the wire bus and Link plumbing, the error panel, capture(),
// live state/theme, the asset URL builders and ctx.map, buildWidgetCtx() and boot().
//
// The template literal below is emitted VERBATIM into the iframe: keep it byte-for-byte,
// and escape any backtick or `${` the emitted code itself needs.

import { WIDGET_ACTIONS_SRC } from './widgetActions'
import { WIDGET_PERSISTENCE_SRC } from './persistence'

export const BRIDGE_BOOT_SRC = `// Inter-widget event bus (widget mode). emit() forwards to the host, which routes
// it through any Links; deliveries from the host fan out to local on() handlers.
const busHandlers = new Map();
// The trace id of the delivery currently being handled, or ''. Anything this document
// emits while it is set is CAUSED by that delivery, so the tag rides along and the host
// can continue the same propagation instead of starting a new one that bounces back.
// Set around the synchronous handler run only: an emit after an await is a new action
// as far as this document can tell, and the host has its own fallback for that case.
var currentTrace = '';
function withTrace(trace, fn){
  const prev = currentTrace;
  currentTrace = typeof trace === 'string' ? trace : '';
  try { fn(); } finally { currentTrace = prev; }
}
function fanout(set, payload){
  if(!set) return;
  set.forEach(cb => { try{ cb(payload); }catch(e){ console.error(e); } });
}
// v42: deliveries that arrive before anything subscribed to their topic. The host posts
// them from the moment this frame says 'ready' — before init, before the module is even
// imported — so the boot window is exactly when a handler is missing. Latest value per
// topic only (a wire carries state, and the newest state is the one that matters), held
// until the first ctx.on() for it or until PARK_GRACE_MS after boot settles; after that
// a topic nobody subscribed to is one this widget does not handle, and is dropped as
// before. Bounded so a frame that never boots cannot grow it.
var parkedBus = new Map();
var parkUntil = Infinity;
const PARK_GRACE_MS = 3000;
function busOn(topic, cb){
  let set = busHandlers.get(topic); if(!set){ set = new Set(); busHandlers.set(topic, set); }
  set.add(cb);
  const held = parkedBus.get(topic);
  if (held) {
    parkedBus.delete(topic);
    // A microtask, not inline: render() is still running, and every handler it registers
    // for this topic in the same pass should see the value, not just the first.
    queueMicrotask(() => withTrace(held.trace, () => fanout(busHandlers.get(topic), held.payload)));
  }
  return () => { const s = busHandlers.get(topic); if(s) s.delete(cb); };
}
function busEmit(topic, payload){ parent.postMessage({ __nexow:true, type:'bus:emit', topic, payload, trace: currentTrace }, '*'); }
function busDeliver(topic, payload, trace){
  const set = busHandlers.get(topic);
  if (set && set.size) { withTrace(trace, () => fanout(set, payload)); return; }
  if (Date.now() > parkUntil) { parkedBus.clear(); return; }
  if (!parkedBus.has(topic) && parkedBus.size >= 64) return;
  parkedBus.set(topic, { payload, trace });
}
// Link mode: handlers keyed by which side (A/B) the event comes from.
const linkHandlers = { A: new Map(), B: new Map() };
// A wire's module is imported asynchronously, so its handlers do not exist for the
// first tick of the frame's life. Events that arrive in that window are QUEUED rather
// than dropped — otherwise the event that made the user create the wire is exactly the
// one it misses. Bounded: a wire that never boots must not grow this forever.
var linkReady = false;
var linkQueue = [];
function linkOn(side, topic, cb){
  const map = linkHandlers[side]; let set = map.get(topic); if(!set){ set = new Set(); map.set(topic, set); }
  set.add(cb); return () => { const s = map.get(topic); if(s) s.delete(cb); };
}
function linkSend(to, topic, payload){ parent.postMessage({ __nexow:true, type:'link:out', to, topic, payload, trace: currentTrace }, '*'); }
function linkDispatch(from, topic, payload, trace){
  const map = linkHandlers[from];
  withTrace(trace, () => fanout(map && map.get(topic), payload));
}
function linkIn(from, topic, payload, trace){
  if(!linkReady){ if(linkQueue.length < 200) linkQueue.push([from, topic, payload, trace]); return; }
  linkDispatch(from, topic, payload, trace);
}
function flushLinkQueue(){
  linkReady = true;
  const q = linkQueue; linkQueue = [];
  for (const e of q) linkDispatch(e[0], e[1], e[2], e[3]);
}
function showError(err){
  const root = document.getElementById('root'); root.innerHTML='';
  const pre = document.createElement('pre');
  pre.textContent = 'Widget error: ' + (err && err.message ? err.message : String(err));
  pre.style.cssText = 'color:var(--nexow-down,#dc2626);font:12px/1.4 var(--nexow-mono,ui-monospace,monospace);padding:8px;white-space:pre-wrap;';
  root.appendChild(pre);
  parent.postMessage({ __nexow:true, type:'error', message: String(err && err.message || err) }, '*');
}
// Snapshot the rendered widget (#root) to a PNG so the host can offer "Download
// image". The opaque-origin sandbox means the host can't read our DOM, so the
// capture must run HERE and the pixels are posted back out. html-to-image is
// pulled from the same CDN widgets use for their own libs; skipFonts avoids the
// @font-face fetches the CSP's connect-src:'none' would block (system fonts
// render fine). pixelRatio bakes in devicePixelRatio × the widget's zoom so the
// image matches what's on screen. Canvas-backed charts are inlined by the lib.
//
// html-to-image inlines <img> by fetch()-ing their src, so an image can only make it
// into the PNG if this document is actually allowed to fetch that URL.
//
// data:/blob: need no network at all. Our own origin is now reachable too (connect-src
// allows it, and the proxies answer with access-control-allow-origin) — which is what
// puts ctx.image() photos and ctx.map tiles back into the capture. Before that, a
// screenshot of a map or photo widget came out with those regions blank, since every
// one of those URLs was skipped here.
//
// Everything else still fails, so it stays skipped rather than spamming "Refused to
// connect because it violates ... connect-src" for a widget that used a raw external
// <img> src (which was already broken on screen for the same reason).
function captureUrlAllowed(url){
  if (!url) return true;
  var s = String(url);
  if (s.startsWith('data:') || s.startsWith('blob:')) return true;
  return !!appOrigin && s.startsWith(appOrigin + '/');
}
function captureNodeAllowed(node){
  var t = node && node.tagName;
  if (!t) return true;
  if (t === 'IFRAME' || t === 'VIDEO' || t === 'AUDIO' || t === 'OBJECT' || t === 'EMBED') return false;
  if (t === 'IMG' || t === 'SOURCE' || t === 'USE' || t === 'IMAGE') {
    var src = node.currentSrc || node.src || (node.href && (node.href.baseVal || node.href)) || '';
    if (src && !captureUrlAllowed(src)) return false;
  }
  return true;
}
async function capture(reqId, opts){
  const root = document.getElementById('root');
  try {
    // ORDERING INVARIANT: nothing may trigger a module load before boot() has had its
    // chance to install the import map — a module loaded first would lock the map out.
    // In practice a capture:request can only follow 'ready' → 'init', but the guard
    // makes that a property of this file rather than of the host's message order.
    if (!booted) throw new Error('capture requested before the widget booted');
    const mod = await import('https://esm.sh/html-to-image@1');
    const toPng = mod.toPng || (mod.default && mod.default.toPng);
    if (typeof toPng !== 'function') throw new Error('html-to-image unavailable');
    var w = root.offsetWidth || 1, h = root.offsetHeight || 1;
    var reqPr = (opts && opts.pixelRatio) || 1;
    // HARD memory guard: cap the output raster so a large widget or high-DPR
    // capture can never allocate a canvas big enough to OOM (and crash / close)
    // the renderer. Both the requested ratio AND the source area are bounded.
    var MAX_PIXELS = 4194304; // 2048*2048
    var prByArea = Math.sqrt(MAX_PIXELS / (w * h));
    var pr = Math.max(0.1, Math.min(reqPr, prByArea, 3));
    const dataUrl = await toPng(root, {
      pixelRatio: pr,
      backgroundColor: (opts && opts.backgroundColor) || undefined,
      skipFonts: true,
      cacheBust: false,
      // Skip nodes html-to-image can't safely rasterize, and media whose URL
      // would force a connect-src-blocked fetch (see captureUrlAllowed).
      filter: captureNodeAllowed
    });
    parent.postMessage({ __nexow:true, type:'capture:result', reqId, dataUrl, width: w, height: h }, '*');
  } catch(err){
    parent.postMessage({ __nexow:true, type:'capture:result', reqId, error: String(err && err.message || err) }, '*');
  }
}
// Persisted runtime state. boot() seeds it from the init message; setState merges
// in place (so ctx.state never goes stale) and forwards the whole object up to the
// host, which continuously journals changes and handles backend synchronization.
let widgetState = {};
function setState(patch){ if(patch && typeof patch === 'object'){ Object.assign(widgetState, patch); parent.postMessage({ __nexow:true, type:'state:set', state: widgetState }, '*'); } }
${WIDGET_PERSISTENCE_SRC}
// Live theme. boot() seeds it; a 'theme:update' message mutates it IN PLACE (so a
// widget reading ctx.theme later sees current colors) and fires onThemeChange
// callbacks so widgets can repaint without the iframe being rebuilt.
let currentTheme = {}; let themeCbs = [];
// Callbacks fired when the widget's screen is shown again after being paused
// off-screen — see the host bridge's resumeData() and ctx.onResume.
let resumeCbs = [];
// The mirror: fired when the screen goes off-view, plus the flag ctx.paused reads.
let pauseCbs = [];
let screenPaused = false;
// True once the current callback list has been told about screenPaused. boot()
// clears the list, so the flag has to clear with it and be set again when the
// fresh callbacks are actually invoked (replayPause, or a later data:pause).
let pauseNotified = false;
function setTheme(t){ for (const k in currentTheme) delete currentTheme[k]; if (t && typeof t === 'object') Object.assign(currentTheme, t); applyThemeVars(currentTheme); }
// Mirror ctx.theme into the --nexow-* CSS variables the base stylesheet (bridgePrologue)
// styles every element with, so a widget that just uses var(--nexow-*) — or styles
// nothing at all — re-skins live on 'theme:update' without an onThemeChange handler.
function applyThemeVars(t){
  const s = document.documentElement.style; const c = (t && t.colors) || {};
  const map = { background: '--nexow-bg', text: '--nexow-text', grid: '--nexow-border', accent: '--nexow-accent', up: '--nexow-up', down: '--nexow-down' };
  for (const k in map) { if (typeof c[k] === 'string' && c[k]) s.setProperty(map[k], c[k]); else s.removeProperty(map[k]); }
  s.colorScheme = t && t.dark ? 'dark' : 'light';
  // Text on a filled accent (primary buttons): whichever of near-black/white contrasts more
  // (0.18 is the luminance where the two contrast ratios cross).
  const acc = parseColor(c.accent);
  if (acc && luminance(acc) > 0.18) s.setProperty('--nexow-accent-fg', '#0a0a0a'); else s.removeProperty('--nexow-accent-fg');
  if (t && typeof t.font === 'string' && t.font) s.setProperty('--nexow-font', t.font); else s.removeProperty('--nexow-font');
  if (t && typeof t.radius === 'string' && t.radius) s.setProperty('--nexow-radius', t.radius); else s.removeProperty('--nexow-radius');
  if (t && t.skeleton === 'static') document.documentElement.dataset.nexowSkeleton = 'static'; else delete document.documentElement.dataset.nexowSkeleton;
}
// The host's own origin, seeded from the init message. Static for the iframe's
// whole lifetime (does not change on a code regeneration), so it lives outside
// boot() rather than being re-threaded through it every time.
let appOrigin = '';
function ctxImage(url){ return appOrigin + '/api/connections/image?u=' + encodeURIComponent(url == null ? '' : String(url)); }
function ctxVideo(url){ return appOrigin + '/api/connections/video?u=' + encodeURIComponent(url == null ? '' : String(url)); }
// ctx.audio() is ctx.video()'s twin, not a second proxy: one streaming route serves
// both, since an <audio> element and a <video> element make the identical ranged GET
// and the route validates the response's own content-type either way. It gets its own
// name because "wrap your mp3 with ctx.video()" is guessable by nobody, and audio was
// unreachable for exactly that long.
function ctxAudio(url){ return ctxVideo(url); }
// A URL TEMPLATE (literal {z}/{x}/{y} tokens, not substituted here) — Leaflet's
// L.tileLayer() does the per-tile substitution itself. The key never appears here:
// it's attached server-side by /api/maps/tile. 'dark' rides along as a flag, not a
// style id — the sandbox never learns the actual dark-variant id, the tile proxy
// resolves it (see DARK_STYLE_VARIANT server-side).
function ctxMapTileUrl(style, opts){
  var scale = opts && Number(opts.scale) === 2 ? '&scale=2' : '';
  // Only meaningful for the dated NASA GIBS layers; ignored server-side otherwise.
  var date = opts && opts.date ? '&date=' + encodeURIComponent(opts.date) : '';
  return appOrigin + '/api/maps/tile?z={z}&x={x}&y={y}&style=' + encodeURIComponent(style || 'streets-v2') + (currentTheme.dark ? '&dark=1' : '') + scale + date;
}
// Street View is an IMAGE URL, not an RPC — same shape as ctxImage, so it drops
// straight into an <img src> in a popup with no await. heading is only sent when the
// widget actually chose one: omitting it lets the provider aim the camera at the
// requested coordinate, whereas sending 0 means due north (usually a wall).
function ctxStreetViewUrl(p){
  p = p || {};
  var q = 'lat=' + encodeURIComponent(Number(p.lat)) + '&lng=' + encodeURIComponent(Number(p.lng));
  if (p.heading !== undefined && p.heading !== null) q += '&heading=' + encodeURIComponent(Number(p.heading));
  if (p.pitch !== undefined && p.pitch !== null) q += '&pitch=' + encodeURIComponent(Number(p.pitch));
  if (p.fov !== undefined && p.fov !== null) q += '&fov=' + encodeURIComponent(Number(p.fov));
  if (p.width) q += '&w=' + encodeURIComponent(Number(p.width));
  if (p.height) q += '&h=' + encodeURIComponent(Number(p.height));
  return appOrigin + '/api/maps/streetview?' + q;
}
// Per-style attribution and zoom ceiling. Mirrors CELESTIAL_MAP_STYLES server-side;
// keep the two in sync by hand (this file is the srcdoc string, it cannot import).
// Attribution is a LICENSING requirement, not decoration — a Moon map crediting
// Google is simply wrong, so it has to vary by style rather than being one constant.
var MAP_BODIES = {
  moon: { attribution: 'NASA/GSFC/ASU — LRO WAC global mosaic', maxZoom: 8 },
  mars: { attribution: 'NASA/JPL/USGS — Viking MDIM 2.1 colour mosaic', maxZoom: 7 },
  // NASA GIBS Earth-observation layers. 512px tiles and EPSG:4326, same as the bodies.
  earth: { attribution: 'MODIS Terra corrected reflectance — NASA EOSDIS GIBS/Worldview', maxZoom: 8, dated: true },
  'earth-night': { attribution: 'VIIRS Black Marble — NASA EOSDIS GIBS/Worldview', maxZoom: 7 },
  'earth-sst': { attribution: 'GHRSST L4 MUR SST — NASA EOSDIS GIBS/Worldview', maxZoom: 6, dated: true },
  bluemarble: { attribution: 'Blue Marble shaded relief — NASA EOSDIS GIBS/Worldview', maxZoom: 7 }
};
// Mirrors SKY_SURVEYS server-side (see skyTileAccess.ts) — keep in sync by hand.
var SKY_ATTRIB = {
  dss: 'DSS colour — CDS/aladin.u-strasbg.fr',
  dss2: 'DSS2 — CDS/aladin.u-strasbg.fr',
  '2mass': '2MASS — IPAC/Caltech & CDS',
  wise: 'AllWISE — NASA/JPL-Caltech & CDS',
  milkyway: 'Mellinger optical survey — CDS'
};
// Aerial imagery may come from either provider — Google where its Map Tiles API will
// serve satellite, a keyless fallback where it refuses (EEA-billed projects get a hard
// 403). Which one drew a given tile is decided per-deployment, server-side, at request
// time, so this string credits BOTH: over-crediting is harmless, while crediting only
// Google for a tile the fallback drew is the licence breach. Mirrors
// attributionForStyle() in server/utils/mapTileAccess.ts — keep the two in sync.
var MAP_IMAGERY_STYLES = { satellite: 1, hybrid: 1 };
var ESRI_ATTRIB = 'Imagery © Esri, Maxar, Earthstar Geographics';
// Where the fallback imagery stops being real. Past this it answers a grey
// "Map data not yet available" tile rather than a 404, which reads as a broken widget
// — so this goes to Leaflet as maxNativeZoom and it upscales instead.
var IMAGERY_MAX_NATIVE_ZOOM = 20;
var map = {
  tileUrl: ctxMapTileUrl,
  attribution: '© Google',
  attributionFor: function(style){
    if (style === 'labels') return ESRI_ATTRIB;
    if (MAP_IMAGERY_STYLES[style]) return '© Google · ' + ESRI_ATTRIB;
    return (MAP_BODIES[style] && MAP_BODIES[style].attribution) || '© Google';
  },
  // Matches MAX_TILE_ZOOM server-side. Exposed so a widget can pass it as Leaflet's
  // maxZoom instead of silently inheriting Leaflet's default 18 — which is two
  // levels short of reading a street name.
  maxZoom: 22,
  maxZoomFor: function(style){ return (MAP_BODIES[style] && MAP_BODIES[style].maxZoom) || 22; },
  maxNativeZoomFor: function(style){
    if (MAP_IMAGERY_STYLES[style]) return IMAGERY_MAX_NATIVE_ZOOM;
    return (MAP_BODIES[style] && MAP_BODIES[style].maxZoom) || 22;
  },
  // The label overlay for imagery — a transparent no-op wherever the base imagery
  // already carries labels, so a widget stacks it unconditionally.
  labelsUrl: function(){ return ctxMapTileUrl('labels'); },
  // The non-Earth bodies, so a widget can offer them without hard-coding the list.
  bodies: ['moon', 'mars'],
  // NASA Earth-observation layers. 'earth' and 'earth-sst' accept an ISO { date } in
  // tileUrl's options, back to 2000 — the same tile on a different day is different
  // imagery, which is the whole point of them.
  earthLayers: ['earth', 'earth-night', 'earth-sst', 'bluemarble'],
  // Every style whose tiles are EPSG:4326 512px rather than Web Mercator 256px. A
  // widget MUST give Leaflet crs: L.CRS.EPSG4326 and tileSize: 512 for these.
  isGeographic: function(style){ return !!MAP_BODIES[style]; },
  // Deep-sky surveys. skyUrl() returns a HiPS survey BASE url — hand it straight to a
  // HiPS client (Aladin Lite), which appends Norder/Dir/Npix itself. This is NOT an
  // {z}/{x}/{y} template and will not work in L.tileLayer: the sky is tiled with
  // HEALPix, not a rectangular grid.
  skySurveys: ['dss', 'dss2', '2mass', 'wise', 'milkyway'],
  skyUrl: function(survey){ return appOrigin + '/api/maps/sky/' + encodeURIComponent(survey || 'dss'); },
  skyAttributionFor: function(survey){ return SKY_ATTRIB[survey] || 'CDS/aladin.u-strasbg.fr'; },
  streetViewUrl: ctxStreetViewUrl,
  streetViewAt: (p) => request('mapStreetViewAt', p || {}),
  geocode: (q) => request('mapGeocode', { q: q }),
  reverseGeocode: (lat, lng) => request('mapGeocode', { lat: lat, lng: lng })
};
// NOTE: cleanModuleCode / hasWidgetExport / hasLinkExport used to live here — ~25 lines
// of doubly-escaped regex inside a template literal, which made them the least testable
// code in the repo and a near-duplicate of app/codegen/sanitize.ts. Stripping prose and
// markdown fences off model output is a HOST concern and now happens there, per file,
// before linking. This document receives module URLs, never raw text.
// The ONE ctx literal. Extracted so mode:'repl' (below) hands the Terminal the
// exact object a widget gets — if the two were built separately they would drift,
// and contractDrift.test.ts only checks that this document MENTIONS each method,
// so a repl-only omission would pass unnoticed.
function buildWidgetCtx(user){
  const root = document.getElementById('root');
  const onThemeChange = (cb) => { if (typeof cb === 'function') themeCbs.push(cb); return () => { const i = themeCbs.indexOf(cb); if (i >= 0) themeCbs.splice(i, 1); }; };
  const onResume = (cb) => { if (typeof cb === 'function') resumeCbs.push(cb); return () => { const i = resumeCbs.indexOf(cb); if (i >= 0) resumeCbs.splice(i, 1); }; };
  const onPause = (cb) => { if (typeof cb === 'function') pauseCbs.push(cb); return () => { const i = pauseCbs.indexOf(cb); if (i >= 0) pauseCbs.splice(i, 1); }; };
  return { mount: root, data, embed, store, persistence, theme: currentTheme, onThemeChange, onResume, onPause, get paused(){ return screenPaused; }, state: widgetState, setState, emit: busEmit, on: busOn, onCleanup: (fn) => cleanups.push(fn), image: ctxImage, video: ctxVideo, audio: ctxAudio, map, files, user: (user && typeof user === 'object') ? user : null, usage, scores, api, room, wallet, backend, app, realtime, db, glance, actions };
}
// ONE import map per document. The host guarantees this by keying the iframe on the
// whole file tree (see frameKey), so any change to any file produces a NEW document
// rather than a second map in this one. If this ever throws, the host reused a frame it
// should have rebuilt — which would silently run stale code, so it is worth the noise.
// Set the moment an 'init' arrives — see the ordering invariant in capture().
var booted = false;
var importMapInstalled = false;
function installImportMap(imports){
  if (importMapInstalled) throw new Error('Widget files changed without a fresh sandbox — rerender the widget.');
  importMapInstalled = true;
  var s = document.createElement('script');
  s.type = 'importmap';
  s.textContent = JSON.stringify({ imports: imports });
  document.head.appendChild(s);
}
// boot() drops the callback lists so the new module starts clean. A data:pause
// that already landed (the host replays it on ready, before the deferred init)
// leaves screenPaused set and rAF parked. The fresh onPause callbacks register
// during render and would otherwise miss that transition: ctx.paused stays true
// while the widget never hears it and keeps running.
function replayPause(){
  if (!screenPaused || pauseNotified) return;
  pauseNotified = true;
  setRafPaused(true);
  pauseCbs.forEach(cb => { try{ cb(); }catch(e){ console.error(e); } });
}
${WIDGET_ACTIONS_SRC}
async function boot(m){
  const mode = m.mode, theme = m.theme, state = m.state, user = m.user;
  widgetActionCalls.forEach(controller => controller.abort()); widgetActionCalls.clear();
  cleanups.forEach(fn => { try{ fn(); }catch(e){} }); cleanups = [];
  busHandlers.clear(); linkHandlers.A.clear(); linkHandlers.B.clear();
  currentTrace = ''; linkReady = false; linkQueue = [];
  // parkedBus is deliberately NOT cleared: what is in it arrived for THIS document
  // between 'ready' and this init, and is what the module about to render needs.
  parkUntil = Infinity;
  // Room handler registries reset with the module; the host resets its own
  // "widget wants room deliveries" flag on each 'ready', so the next handler
  // registration re-sends room:subscribe.
  roomEventHandlers.clear(); roomChangeHandlers = []; roomMemberHandlers = []; roomSubscribed = false;
  // Same for the app channels: the host drops every acquired channel on 'ready',
  // so the fresh module's first subscribe() re-sends realtime:subscribe (and the
  // first presence() re-sends realtime:presence).
  realtimeHandlers.clear(); presenceHandlers.clear(); presenceLast.clear();
  themeCbs = []; resumeCbs = []; pauseCbs = []; pauseNotified = false; setTheme(theme);
  widgetState = (state && typeof state === 'object') ? state : {};
  const root = document.getElementById('root'); root.innerHTML='';
  // Terminal mode (the Logs tab). Build the SAME ctx a widget gets, publish it
  // for the REPL, and stop: no cleanModuleCode, no data: URL, no import(), no
  // render(). This frame exists so ctx.data.history(...) can be typed by hand,
  // and it must never become a second live instance of the widget — that would
  // double every subscription, re-run every side effect, and race the real
  // frame's ctx.store/ctx.setState writes.
  //
  // ctx.mount stays the real (empty) #root rather than null, so a pasted widget
  // snippet doing ctx.mount.appendChild / getBoundingClientRect() still works.
  if (mode === 'repl') { armRepl(buildWidgetCtx(user)); replayPause(); return; }
  try {
    // Linking happened on the HOST (see ~/widgets/moduleGraph): this frame receives a
    // data: URL for the entry module and, for a multi-file widget, an import map keyed
    // by bare '@w/<path>' specifiers. A single-file widget carries no map at all, so its
    // path through here is what it always was.
    //
    // The map MUST be installed before the first import() — that ordering is the whole
    // reason this script is classic rather than a module.
    if (m.linkError) throw new Error(m.linkError);
    if (m.imports) installImportMap(m.imports);
    const mod = await import(m.entryUrl);
    if (mode === 'link') {
      if (typeof mod.connect !== 'function') throw new Error('Link module has no connect() export');
      const ctx = {
        fromA: (t, cb) => linkOn('A', t, cb), fromB: (t, cb) => linkOn('B', t, cb),
        toA: (t, p) => linkSend('A', t, p), toB: (t, p) => linkSend('B', t, p),
        onCleanup: (fn) => cleanups.push(fn)
      };
      await mod.connect(ctx);
      // Handlers are registered — release anything that arrived while importing.
      flushLinkQueue();
    } else {
      if (typeof mod.render !== 'function') throw new Error('Widget module has no render() export');
      await mod.render(buildWidgetCtx(user));
    }
  } catch(err){ showError(err); }
  // A widget/link frame is NOT a terminal. Settling replArmed with null makes an
  // eval:request sent here answer with an error instead of hanging until the
  // host's timeout.
  //
  // 'boot:done' tells the host this document has something to show (or an error
  // panel) so it can take its loading indicator down. Sent from the finally so a
  // throwing render() ends the wait too — a stuck spinner over a red error panel
  // reads as "still working" when nothing is.
  // A wire whose module threw never reached flushLinkQueue(), so release it here too:
  // the queue exists to bridge the import, not to hold events for a frame that is
  // never going to handle them.
  // The parked wire values get a short grace past boot for a render() that subscribes
  // after one more await; see parkedBus.
  finally { replayPause(); if (mode === 'link') flushLinkQueue(); parkUntil = Date.now() + PARK_GRACE_MS; armRepl(null); parent.postMessage({ __nexow:true, type:'boot:done' }, '*'); }
}
`
