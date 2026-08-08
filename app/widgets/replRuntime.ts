// Sandbox-side runtime for Terminal mode (the Logs tab's REPL).
//
// This is a SOURCE STRING, not a module: it runs inside the widget iframe, which
// has an opaque origin and cannot import anything from the host. It is
// interpolated into SANDBOX_SRCDOC (see sandbox.ts) and therefore shares module
// scope with the rest of the sandbox script.
//
// It lives in its own file rather than inline in that template literal for two
// reasons: the srcdoc literal forces every backslash to be doubled (compare the
// regexes in cleanModuleCode), and a string in its own file can be compiled and
// unit-tested directly:
//
//   const make = new Function('parent', REPL_RUNTIME_SRC + '; return { inspect, nxKind, runEval, armRepl }')
//   const api = make({ postMessage: spy })
//
// Two hard constraints, both load-bearing:
//   - No backtick and no ${ anywhere in the source. It is interpolated into a
//     template literal; anything else would have to be escaped here, which is
//     exactly the pain this file exists to avoid.
//   - No literal closing script tag, which would end the srcdoc's script early.
//     Hence nxEl() BUILDS its angle brackets from parts at runtime.
//
// Everything is `function`/`var` so it is hoisted and initialized the moment the
// interpolation point is reached — fmt() below calls inspect(), and a widget can
// console.log before the rest of the document has finished evaluating.

export const REPL_RUNTIME_SRC = `
// --- Terminal (mode:'repl') -------------------------------------------------
// Budgets. Depth and item caps alone do not bound a WIDE shallow object, so a
// single running character budget (NX_CHARS) is threaded through the recursion
// on top of them.
var NX_DEPTH = 3, NX_ITEMS = 100, NX_KEYS = 50, NX_STR = 400, NX_CHARS = 20000, NX_STACK = 12, NX_WRAP = 120;

function nxKind(v){
  if (v === null) return 'null';
  var t = typeof v;
  if (t === 'undefined' || t === 'boolean' || t === 'number' || t === 'bigint' || t === 'string' || t === 'symbol' || t === 'function') return t;
  try { if (v instanceof Error) return 'error'; } catch(e){}
  return 'object';
}

function nxStr(v){
  var cut = v.length > NX_STR ? v.slice(0, NX_STR) : v, s;
  try { s = JSON.stringify(cut); } catch(e){ s = '"' + cut + '"'; }
  if (typeof s !== 'string') s = '"' + cut + '"';
  return v.length > NX_STR ? s.slice(0, -1) + '…"' : s;
}

function nxFn(v){
  var src = '', name = '';
  // via .call so a Proxy cannot intercept a .toString lookup and lie about it
  try { src = Function.prototype.toString.call(v); } catch(e){}
  try { name = typeof v.name === 'string' ? v.name : ''; } catch(e){}
  if (src.slice(0, 5) === 'class') return 'class ' + (name || '(anonymous)');
  return 'ƒ ' + (name || '(anonymous)') + '()';
}

function nxErr(v){
  var s;
  try { s = (typeof v.stack === 'string' && v.stack) ? v.stack : (String(v.name || 'Error') + ': ' + String(v.message)); }
  catch(e){ s = 'Error'; }
  var lines = String(s).split('\\n');
  if (lines.length > NX_STACK) lines = lines.slice(0, NX_STACK).concat(['    …']);
  return lines.join('\\n');
}

function nxEl(v){
  // Angle brackets are assembled here, never written as literals: a closing
  // script tag in this source would terminate the srcdoc's script element.
  var lt = String.fromCharCode(60), gt = String.fromCharCode(62);
  try {
    var out = lt + String(v.tagName || '').toLowerCase();
    var id = v.getAttribute ? v.getAttribute('id') : null;
    if (id) out += ' id="' + id + '"';
    var cls = v.getAttribute ? v.getAttribute('class') : null;
    if (cls) out += ' class="' + cls + '"';
    return out + gt;
  } catch(e){ return lt + 'element' + gt; }
}

function nxCtor(v){
  try {
    var c = v.constructor, n = (c && typeof c.name === 'string') ? c.name : '';
    return (n && n !== 'Object') ? n : '';
  } catch(e){ return ''; }
}

function nxTag(v){
  try { return Object.prototype.toString.call(v); } catch(e){ return '[object Object]'; }
}

/** Depth-capped placeholder: enough to tell you what you would get by drilling in. */
function nxShort(v, tag){
  if (tag === '[object Array]') { try { return 'Array(' + (v.length >>> 0) + ')'; } catch(e){ return 'Array'; } }
  var n = nxCtor(v);
  return n ? n + ' {…}' : '{…}';
}

// pad=false renders [1, 2] rather than [ 1, 2 ]: braces get inner spaces, square
// brackets do not, which is what every console does and what reads as an array
// rather than a set.
function nxWrap(parts, open, close, prefix, depth, pad){
  if (!parts.length) return prefix + open + close;
  var gap = pad === false ? '' : ' ';
  var one = prefix + open + gap + parts.join(', ') + gap + close;
  // Only the top level wraps. Nested values stay on one line so a deep object
  // does not turn into a staircase.
  if (depth > 0 || one.length <= NX_WRAP) return one;
  return prefix + open + '\\n  ' + parts.join(',\\n  ') + '\\n' + close;
}

function nxEntries(v, depth, seen, st){
  var keys;
  try { keys = Object.keys(v); } catch(e){ return ['[unreadable]']; }
  var more = 0, out = [], i;
  if (keys.length > NX_KEYS) { more = keys.length - NX_KEYS; keys = keys.slice(0, NX_KEYS); }
  for (i = 0; i < keys.length; i++){
    if (st.n > NX_CHARS) { more += keys.length - i; break; }
    var key = keys[i], piece, d = null;
    try { d = Object.getOwnPropertyDescriptor(v, key); } catch(e){ d = null; }
    // A getter is NEVER invoked: it can be expensive, can throw, and can have
    // side effects. Inspecting a value must not mutate the widget.
    if (!d) piece = '[unreadable]';
    else if (d.get) piece = '(…)';
    else { try { piece = nxWalk(d.value, depth + 1, seen, st); } catch(e){ piece = '[throws]'; } }
    var s = key + ': ' + piece;
    st.n += s.length;
    out.push(s);
  }
  if (more) out.push('… ' + more + ' more');
  return out;
}

function nxItems(list, depth, seen, st){
  var out = [], i;
  for (i = 0; i < list.length; i++){
    if (st.n > NX_CHARS) break;
    var piece;
    try { piece = nxWalk(list[i], depth + 1, seen, st); } catch(e){ piece = '[throws]'; }
    st.n += piece.length;
    out.push(piece);
  }
  return out;
}

function nxWalk(v, depth, seen, st){
  var k = nxKind(v);
  if (k === 'undefined') return 'undefined';
  if (k === 'null') return 'null';
  if (k === 'boolean') return String(v);
  if (k === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (k === 'bigint') return String(v) + 'n';
  if (k === 'string') return nxStr(v);
  if (k === 'symbol') { try { return String(v); } catch(e){ return 'Symbol()'; } }
  if (k === 'function') return nxFn(v);
  if (k === 'error') return nxErr(v);

  // Object.keys(window) is a wall of text and never what you meant.
  try { if (typeof window !== 'undefined' && v === window) return 'Window'; } catch(e){}
  if (seen.has(v)) return '[Circular]';

  var tag = nxTag(v);
  if (tag === '[object Date]') { try { var ms = v.getTime(); return ms === ms ? v.toISOString() : 'Invalid Date'; } catch(e){ return 'Invalid Date'; } }
  if (tag === '[object RegExp]') { try { return String(v); } catch(e){ return 'RegExp'; } }
  // Only ever a NESTED promise: the runner already awaited the top-level value.
  if (tag === '[object Promise]') return 'Promise';
  if (tag === '[object ArrayBuffer]') { try { return 'ArrayBuffer(' + v.byteLength + ')'; } catch(e){ return 'ArrayBuffer'; } }
  try {
    if (typeof Node !== 'undefined' && v instanceof Node) {
      if (typeof Element !== 'undefined' && v instanceof Element) return nxEl(v);
      return '#' + String(v.nodeName || 'node').toLowerCase();
    }
  } catch(e){}

  if (depth >= NX_DEPTH) return nxShort(v, tag);

  // Path-based, not global: add before recursing and remove after, so a shared
  // (non-cyclic) node prints twice instead of being called circular.
  seen.add(v);
  try {
    if (tag === '[object Map]'){
      var mpairs = [], mtotal = 0;
      try {
        v.forEach(function(val, key){ mtotal++; if (mpairs.length < NX_ITEMS) mpairs.push([key, val]); });
      } catch(e){ return 'Map'; }
      var mout = [], mi;
      for (mi = 0; mi < mpairs.length; mi++){
        if (st.n > NX_CHARS) break;
        var mk, mv;
        try { mk = nxWalk(mpairs[mi][0], depth + 1, seen, st); } catch(e){ mk = '[throws]'; }
        try { mv = nxWalk(mpairs[mi][1], depth + 1, seen, st); } catch(e){ mv = '[throws]'; }
        st.n += mk.length + mv.length;
        mout.push(mk + ' => ' + mv);
      }
      if (mtotal > mout.length) mout.push('… ' + (mtotal - mout.length) + ' more');
      return nxWrap(mout, '{', '}', 'Map(' + mtotal + ') ', depth);
    }

    if (tag === '[object Set]'){
      var svals = [], stotal = 0;
      try {
        v.forEach(function(val){ stotal++; if (svals.length < NX_ITEMS) svals.push(val); });
      } catch(e){ return 'Set'; }
      var sout = nxItems(svals, depth, seen, st);
      if (stotal > sout.length) sout.push('… ' + (stotal - sout.length) + ' more');
      return nxWrap(sout, '{', '}', 'Set(' + stotal + ') ', depth);
    }

    var isView = false;
    try { isView = typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(v) && !(typeof DataView !== 'undefined' && v instanceof DataView); } catch(e){}
    if (isView || tag === '[object Array]'){
      var len = 0;
      try { len = v.length >>> 0; } catch(e){}
      var slice = [], si;
      for (si = 0; si < len && si < NX_ITEMS; si++){ try { slice.push(v[si]); } catch(e){ slice.push(undefined); } }
      var aout = nxItems(slice, depth, seen, st);
      if (len > aout.length) aout.push('… ' + (len - aout.length) + ' more');
      var aprefix = isView ? (nxCtor(v) || 'TypedArray') + '(' + len + ') ' : (len > NX_ITEMS ? '(' + len + ') ' : '');
      return nxWrap(aout, '[', ']', aprefix, depth, false);
    }

    var name = nxCtor(v);
    return nxWrap(nxEntries(v, depth, seen, st), '{', '}', name ? name + ' ' : '', depth);
  } finally {
    seen.delete(v);
  }
}

/** Devtools-style rendering of any value. Always returns a string, never throws. */
function inspect(v){
  var st = { n: 0 }, out;
  try { out = nxWalk(v, 0, new Set(), st); } catch(e){ try { out = String(v); } catch(e2){ out = '[unrenderable]'; } }
  if (out.length > NX_CHARS) out = out.slice(0, NX_CHARS) + '… (truncated)';
  return out;
}

var replCtx = null;
// What this document is, as of its latest boot: 0 unknown, 1 a repl frame,
// -1 a widget/link frame. Deliberately NOT a one-shot promise — boot() runs
// again on every 'init', so a document that first came up as a widget must
// still be able to arm later, and vice versa. A promise that resolved once
// would latch the first answer forever.
var replMode = 0;
var replWaiters = [];

function armRepl(ctx){
  replCtx = ctx || null;
  replMode = ctx ? 1 : -1;
  if (ctx) {
    // Non-writable: eval below is SLOPPY mode, so a typo 'ctx = 5' would
    // otherwise silently clobber the session's only handle. Configurable so a
    // re-boot can redefine it.
    try { Object.defineProperty(globalThis, 'ctx', { value: ctx, writable: false, configurable: true, enumerable: true }); } catch(e){}
  }
  var waiting = replWaiters;
  replWaiters = [];
  waiting.forEach(function(resolve){ try { resolve(replMode === 1); } catch(e){} });
}

/** Settles once this document knows what it is, so an eval:request that beats
 *  the init round-trip WAITS instead of failing, and one sent to a widget frame
 *  gets a real error rather than hanging until the host's timeout. */
function whenArmed(){
  if (replMode !== 0) return Promise.resolve(replMode === 1);
  return new Promise(function(resolve){ replWaiters.push(resolve); });
}

function replReply(reqId, ok, kind, value){
  try { parent.postMessage({ __nexow:true, type:'eval:result', reqId: reqId, ok: ok, kind: kind, value: value }, '*'); } catch(e){}
}

async function runEval(reqId, source){
  var isRepl = await whenArmed();
  if (!isRepl) return replReply(reqId, false, 'error', 'Terminal is not available in this frame');
  var src = String(source == null ? '' : source);
  try {
    var fn;
    // Expression first, statements second — the devtools rule. Wrapping as
    // 'return (X\\n)' makes a bare {a:1} an object literal instead of a block and
    // survives a trailing line comment. The async IIFE buys top-level await and
    // unwraps a returned promise for free.
    //
    // INDIRECT eval, deliberately. A direct eval here would compile in MODULE
    // scope and hand the command line this document's bridge internals —
    // 'pending', 'subs', 'reqSeq', request() — i.e. the ability to wedge or MITM
    // the widget's own RPCs. (0, eval) compiles in global scope, so the REPL
    // sees exactly ctx plus real globals, matching a widget module's own reach.
    // It is also sloppy mode, so a bare 'x = 5' persists across commands the way
    // devtools users expect (top-level let/const stay per-command; that is a
    // spec limit, not a shortcut).
    try { fn = (0, eval)('(async () => { return (' + src + '\\n); })'); }
    catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      // The statement form's SyntaxError is the one worth reporting: it is the
      // parse the user actually meant.
      fn = (0, eval)('(async () => {' + src + '\\n})');
    }
    var value = await fn();
    if (value !== undefined) { try { globalThis._ = value; } catch(e){} }
    replReply(reqId, true, nxKind(value), inspect(value));
  } catch (err) {
    var thrown = nxKind(err) === 'error' ? inspect(err) : 'Uncaught ' + inspect(err);
    replReply(reqId, false, 'error', thrown);
  }
}
`
