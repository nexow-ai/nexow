// SANDBOX_SRCDOC, part 5 of 5: the inbound host-message dispatcher, the DOM listeners
// (focus, keyboard chords, context menu, link interception, the form guard), the
// 'ready' post, and the close of the bridge script and document.
//
// The template literal below is emitted VERBATIM into the iframe: keep it byte-for-byte,
// and escape any backtick or `${` the emitted code itself needs.

export const BRIDGE_LISTENERS_SRC = `window.addEventListener('message', (e) => {
  // Only the HOST may drive this document. Without this, any nested browsing
  // context the widget creates — an iframe it appends, a frame a CDN library
  // opens — could postMessage up and forge an 'init' (booting arbitrary code
  // into this frame), a 'data:response' (spoofing an account or market result
  // the widget then trusts and trades on), or an 'eval:request'. Comparing
  // WindowProxy identities is allowed cross-origin; it reads no properties.
  // It also rejects a MessageEvent synthesized inside this document (source null).
  if (e.source !== parent) return;
  const m = e.data; if(!m || m.__nexow !== true) return;
  if (m.type === 'init') { appOrigin = typeof m.appOrigin === 'string' ? m.appOrigin : ''; booted = true; boot(m); }
  else if (m.type === 'actions:request'){ widgetActionRequest(m); }
  else if (m.type === 'actions:cancel'){ const call=widgetActionCalls.get(m.reqId); if(call) call.abort(); widgetActionCalls.delete(m.reqId); }
  else if (m.type === 'eval:request'){ runEval(m.reqId, m.source); }
  else if (m.type === 'capture:request'){ capture(m.reqId, m.opts); }
  else if (m.type === 'perf:request'){ perfReply(m.reqId, m.audit === true); }
  else if (m.type === 'theme:update'){ setTheme(m.theme); themeCbs.forEach(cb => { try{ cb(currentTheme); }catch(e){ console.error(e); } }); }
  else if (m.type === 'data:pause'){ const was = screenPaused; screenPaused = true; setRafPaused(true); if (!was) { pauseNotified = true; pauseCbs.forEach(cb => { try{ cb(); }catch(e){ console.error(e); } }); } }
  else if (m.type === 'data:resume'){ screenPaused = false; pauseNotified = false; setRafPaused(false); resumeCbs.forEach(cb => { try{ cb(); }catch(e){ console.error(e); } }); }
  else if (m.type === 'frame:hold'){ setFrameHeld(true); }
  else if (m.type === 'frame:release'){ setFrameHeld(false); }
  else if (m.type === 'files:changed'){ fanout(fileChangeCbs, m.files || []); }
  else if (m.type === 'files:dropped'){ fanout(fileDropCbs, m.files || []); }
  else if (m.type === 'files:response' || m.type === 'data:response' || m.type === 'embed:response' || m.type === 'store:response' || m.type === 'persistence:response' || m.type === 'glance:response' || m.type === 'usage:response' || m.type === 'scores:response' || m.type === 'api:response' || m.type === 'room:response' || m.type === 'wallet:response'){ const p = pending.get(m.reqId); if(!p) return; pending.delete(m.reqId); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); }
  // The app replies carry an { ok, result | error } envelope: ONLY ok:false rejects,
  // so a null/false/[] result (an environmental state) resolves as a value.
  else if (m.type === 'backend:response' || m.type === 'app:response' || m.type === 'db:response' || m.type === 'realtime:response'){ const p = pending.get(m.reqId); if(!p) return; pending.delete(m.reqId); m.ok === false ? p.reject(new Error(typeof m.error === 'string' && m.error ? m.error : 'backend error')) : p.resolve(m.result === undefined ? null : m.result); }
  else if (m.type === 'realtime:event'){ realtimeDeliver(m); }
  else if (m.type === 'realtime:roster'){ presenceDeliver(m); }
  // A terminal subscription error is delivered TO THE WIDGET as cb(null, error), not just
  // logged. It used to dead-end in console.error, so a widget that only subscribes (no
  // history() call) had no way to learn its stream had died: it rendered blank forever with
  // no user-visible cause, and could not show the "Connect <provider>" message the codegen
  // prompt asks it to. The second argument is additive, so existing one-arg callbacks are
  // unaffected — they simply keep ignoring it.
  else if (m.type === 'data:tick'){ const cb = subs.get(m.subId); if(!cb) return; if (m.error){ subs.delete(m.subId); try { cb(null, { message: String(m.error) }); } catch(e){ console.error(e); } console.error('Live data subscription failed: ' + m.error); } else cb(m.candle); }
  else if (m.type === 'bus:deliver'){ busDeliver(m.topic, m.payload, m.trace); }
  else if (m.type === 'room:deliver'){ roomDeliver(m); }
  else if (m.type === 'link:in'){ linkIn(m.from, m.topic, m.payload, m.trace); }
});
window.addEventListener('pointerdown', () => {
  parent.postMessage({ __nexow:true, type:'focus' }, '*');
});
// Default chords from SHORTCUT_DEFS + digit screen jumps. Must stay in the
// iframe: preventDefault is too late once the event has been posted to the
// parent. Copy/paste/select-all (C/V/X/A) are left for the widget.
function nexowIsAppShortcut(e){
  const k = (e.key || '').toLowerCase();
  const c = e.code || '';
  if (e.metaKey || e.ctrlKey) {
    if (e.altKey && (k==='1'||k==='2'||k==='3'||k==='4'||k==='5'||k==='s')) return true;
    return k==='z'||k==='d'||k==='l'||k===','||k==='arrowleft'||k==='arrowright'||k==='n'||k==='s';
  }
  if (e.altKey) return k==='f'||k==='b'||k==='d';
  // Canvas zoom (+/−/0), with or without Shift. Match e.code: Shift on
  // Spanish plus is asterisk.
  if (!e.metaKey && !e.ctrlKey && !e.altKey && (
    k==='='||k==='+'||k==='-'||k==='_'||k==='0'||k==='*'
    || c==='Equal'||c==='Minus'||c==='Digit0'||c==='NumpadAdd'||c==='NumpadSubtract'||c==='Numpad0'
    || c==='BracketRight'||c==='Slash'
  )) return true;
  if (e.shiftKey) return k==='l'||k==='h'||k==='w'||k==='u'||k==='o'||k==='s'||k==='t';
  if (k>='1' && k<='9') return true;
  return k==='n'||k==='e'||k==='l'||k==='k'||k==='s'||k==='f'||k==='h'||k==='t'||k==='p'||k==='b'||k==='o'||k==='g'||k==='i'||k==='a'||k==='r'||k==='c'||k==='m'||k==='backspace'||k==='escape';
}
window.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t && t.isContentEditable)) return;
  parent.postMessage({ __nexow:true, type:'keydown', key: e.key, code: e.code, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey }, '*');
  // Swallow default app chords so they don't also type into the widget. Copy /
  // paste / select-all stay with the widget (Ctrl/Cmd + C/V/X/A).
  if (nexowIsAppShortcut(e)) e.preventDefault();
});
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  parent.postMessage({ __nexow:true, type:'contextmenu', x: e.clientX, y: e.clientY }, '*');
});
// A link inside a widget cannot navigate anywhere useful: the sandbox is
// allow-scripts only, so target="_blank" is silently swallowed by the browser, a
// plain external href REPLACES this document (and the bridge goes silent), and a
// relative href resolves against the APP origin and hits X-Frame-Options: DENY.
// All three read to the user as "the link is broken". Report the click up instead
// and let the host decide what it means.
//
// BUBBLE phase, and we bail on defaultPrevented: a widget that owns its own
// <a href="#" onclick> tabs has already called preventDefault by the time we run,
// so it keeps working untouched — and that is also the documented opt-out, next to
// the explicit data-nexow-no-embed attribute. A capture-phase listener would break
// all of it. We never stopPropagation, so the widget's own delegated handlers
// still see every event.
//
// getAttribute('href'), NOT a.href: the IDL property has already been resolved by
// the browser against the srcdoc's inherited base (the app origin), which destroys
// exactly the distinction the host needs — "/alice" (an in-app profile route the
// codegen prompt asks for) versus a real external site.
function nexowSiteLinkAt(e){
  if (e.defaultPrevented || !e.isTrusted) return null;
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed) return null; // a text drag fires a click on mouseup
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const node = path[0] || e.target;
  const a = node && node.closest ? node.closest('a[href], area[href]') : null;
  if (!a || a.hasAttribute('data-nexow-no-embed')) return null;
  const raw = (a.getAttribute('href') || '').trim();
  if (!raw || raw.charAt(0) === '#') return null;
  if (/^(javascript|data|blob|about|file|vbscript):/i.test(raw)) return null;
  return { a: a, raw: raw };
}
function nexowReportSiteOpen(e){
  if (e.button !== 0 && e.button !== 1) return;
  const hit = nexowSiteLinkAt(e);
  if (!hit) return;
  e.preventDefault();
  // The link's full rect, clamped to this iframe's viewport, so the host can morph
  // a card out of the actual link — and so a full-bleed or wrapped anchor can't
  // produce a flyer the size of the whole widget.
  const r = hit.a.getBoundingClientRect();
  const vw = document.documentElement.clientWidth || 0;
  const vh = document.documentElement.clientHeight || 0;
  const x = Math.max(0, r.left), y = Math.max(0, r.top);
  parent.postMessage({ __nexow:true, type:'site:open',
    href: hit.raw,
    text: (hit.a.textContent || '').trim().slice(0, 80),
    x: x, y: y,
    w: Math.max(8, Math.min(r.width, vw - x)),
    h: Math.max(8, Math.min(r.height, vh - y)),
    // Cmd/Ctrl/Shift or middle-click is the escape hatch — the host opens a real
    // browser tab instead of a widget. These modifiers do nothing at all today.
    // data-nexow-open="tab" asks for the same outcome explicitly: a widget cannot
    // window.open (no allow-popups), so this is the only way its own markup can
    // offer a working "open the real site" button.
    alt: e.button === 1 || !!(e.metaKey || e.ctrlKey || e.shiftKey)
      || hit.a.getAttribute('data-nexow-open') === 'tab' }, '*');
}
// <a download href="blob:…|data:…"> — the way every tutorial saves a generated file —
// is dropped by the browser here (no allow-downloads). Hand the click's file to
// ctx.files.download instead, so the obvious code works. Same bubble-phase,
// defaultPrevented opt-out as links above.
function nexowSaveDownloadLink(e){
  if (e.button !== 0 || e.defaultPrevented || !e.isTrusted) return;
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const node = path[0] || e.target;
  const a = node && node.closest ? node.closest('a[href]') : null;
  if (!a) return;
  const raw = (a.getAttribute('href') || '').trim();
  if (!/^(blob|data):/i.test(raw)) return;
  if (!a.hasAttribute('download') && !/^blob:/i.test(raw)) return;
  e.preventDefault();
  const name = a.getAttribute('download') || 'download';
  fetch(raw).then(function(r){ return r.blob(); })
    .then(function(b){ return files.download(name, b); })
    .catch(function(err){ console.error('[nexow] download failed:', err && err.message ? err.message : err); });
}
window.addEventListener('click', nexowSaveDownloadLink);
window.addEventListener('click', nexowReportSiteOpen);
window.addEventListener('auxclick', nexowReportSiteOpen);
// A <form> in here can only ever navigate: this frame is sandbox="allow-scripts"
// with no allow-forms, so the browser BLOCKS the submission and logs
// "Blocked form submission to '' because the form's frame is sandboxed". Generated
// widgets reach for a form constantly (any <input> inside one submits implicitly on
// Enter), and when they do, the user's typed entry vanishes with nothing on screen
// to explain it. Cancelling the default here makes Enter a no-op instead of a dead
// end — and it is capture-phase preventDefault, NOT stopPropagation, so the
// widget's own 'submit' handler still runs and can do the real work.
document.addEventListener('submit', (e) => { e.preventDefault(); }, true);
parent.postMessage({ __nexow:true, type:'ready' }, '*');
})();
<\/script></body></html>`
