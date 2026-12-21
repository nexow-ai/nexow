// SANDBOX_SRCDOC, part 3 of 5: the remaining ctx service surfaces — ctx.api, ctx.room,
// ctx.wallet, the app surface (ctx.backend / ctx.app / ctx.db / ctx.realtime), ctx.data,
// ctx.embed and ctx.files.
//
// The template literal below is emitted VERBATIM into the iframe: keep it byte-for-byte,
// and escape any backtick or `${` the emitted code itself needs.

export const BRIDGE_SERVICES_SRC = `// ctx.api — calling a widget's published HTTP API (its own, or someone else's).
//
// This document has no useful network of its own against our origin: it carries
// no allow-same-origin, so a fetch() to us arrives with a null Origin and NO
// cookies, and every authenticated tier would refuse it. The HOST makes the
// call, with the viewer's real session, and hands back the result.
//
// The widget names PARTS (user / widget / controller / endpoint), never a URL:
// the host builds the address itself, so widget code cannot point this at
// /api/vault or any other app route and have it called with the viewer's
// credentials.
function apiRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'api:request', reqId, method, params }, '*');
  });
}
const api = {
  // ctx.api.get('alice/btc-tracker/quotes/latest', { symbol: 'EUR_USD' })
  get: (path, params) => apiRequest('get', { path, params: params || {} }),
  post: (path, body) => apiRequest('post', { path, body: body || {} }),
  // This widget's OWN api: 'quotes/latest' — the host resolves who and which.
  self: (path, params) => apiRequest('self', { path, params: params || {} }),
  selfPost: (path, body) => apiRequest('selfPost', { path, body: body || {} }),
  // What this widget publishes, so code can adapt instead of guessing.
  info: () => apiRequest('info', {})
};
// ctx.room — the shared live board of a PUBLIC widget. Same postMessage-RPC
// shape as usage above; the host resolves every call against the widget's
// lineage id and the viewer's audience standing — this document never sees
// either. Realtime deliveries (shared-key changes, ephemeral events, the
// presence roster) arrive as 'room:deliver' messages and fan out to the local
// handler registries below.
function roomRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'room:request', reqId, method, params }, '*');
  });
}
let roomSubscribed = false;
const roomEventHandlers = new Map();
let roomChangeHandlers = [];
let roomMemberHandlers = [];
function roomEnsureSubscribed(){ if (!roomSubscribed){ roomSubscribed = true; parent.postMessage({ __nexow:true, type:'room:subscribe' }, '*'); } }
function roomOn(event, cb){
  if (typeof cb !== 'function') return () => {};
  let set = roomEventHandlers.get(event); if(!set){ set = new Set(); roomEventHandlers.set(event, set); }
  set.add(cb); roomEnsureSubscribed();
  return () => { const s = roomEventHandlers.get(event); if(s) s.delete(cb); };
}
function roomOnChange(cb){ if (typeof cb !== 'function') return () => {}; roomChangeHandlers.push(cb); roomEnsureSubscribed(); return () => { const i = roomChangeHandlers.indexOf(cb); if (i >= 0) roomChangeHandlers.splice(i, 1); }; }
function roomOnMembers(cb){ if (typeof cb !== 'function') return () => {}; roomMemberHandlers.push(cb); roomEnsureSubscribed(); return () => { const i = roomMemberHandlers.indexOf(cb); if (i >= 0) roomMemberHandlers.splice(i, 1); }; }
function roomDeliver(m){
  if (m.kind === 'event'){ const set = roomEventHandlers.get(m.event); if(set) set.forEach(cb => { try{ cb(m.payload, m.from || null); }catch(e){ console.error(e); } }); }
  else if (m.kind === 'change'){ roomChangeHandlers.forEach(cb => { try{ cb(m.item); }catch(e){ console.error(e); } }); }
  else if (m.kind === 'members'){ roomMemberHandlers.forEach(cb => { try{ cb(m.members || []); }catch(e){ console.error(e); } }); }
}
const room = {
  info: () => roomRequest('info', {}),
  get: (key) => roomRequest('get', { key }),
  list: (opts) => roomRequest('list', opts || {}),
  put: (key, value) => roomRequest('put', { key, value }),
  delete: (key) => roomRequest('delete', { key }),
  send: (event, payload) => roomRequest('send', { event, payload }),
  members: () => roomRequest('members', {}),
  on: roomOn,
  onChange: roomOnChange,
  onMembers: roomOnMembers
};
// ctx.wallet — every call round-trips to the host, which owns the one-time
// address consent, the per-transaction approval sheet (rendered OUTSIDE this
// iframe) and the actual signing wallet. This document can neither see keys
// nor fake an approval.
function walletRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'wallet:request', reqId, method, params }, '*');
  });
}
const wallet = {
  address: () => walletRequest('address', {}),
  proposeTransfer: (params) => walletRequest('proposeTransfer', params || {})
};
// ctx.backend.call / ctx.app.me / ctx.db.query / ctx.realtime.subscribe — the
// APP surface of a widget that ships app.json + backend/. Same postMessage-RPC
// shape as the members above, with one difference in the reply: the host answers
// { ok:true, result } or { ok:false, error }, and ONLY ok:false rejects. That is
// what lets an environmental state (nothing deployed, signed out, not a member)
// resolve to the call's empty value (null / false / [] / an empty page) while a
// backend error — the route threw, an unknown route, a bad query — reaches the
// widget as a rejection it must render. The host resolves which deployment this
// copy targets and calls it with the viewer's session; this document never sees
// a deployment id, a channel topic or a URL.
function appRpc(type, fields){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage(Object.assign({ __nexow:true, type: type, reqId: reqId }, fields), '*');
  });
}
const backend = {
  // ctx.backend.call('quote', { symbol }) -> api.quote(req, ctx) in backend/index.js
  call: (name, input) => appRpc('backend:call', { name: name, input: input === undefined ? null : input })
};
const app = {
  me: () => appRpc('app:request', { method: 'me', params: {} }),
  join: () => appRpc('app:request', { method: 'join', params: {} }),
  members: (opts) => appRpc('app:request', { method: 'members', params: opts || {} }),
  target: () => appRpc('app:request', { method: 'target', params: {} })
};
const db = {
  // ctx.db.query('orders', { where: { status: 'open' }, sort: '-createdAt', limit: 50, cursor })
  query: (collection, q) => appRpc('db:query', { collection: collection, q: q || {} })
};
// ctx.realtime.subscribe — per-channel handler sets. The FIRST handler on a channel
// asks the host to acquire its socket (realtime:subscribe), the LAST removal releases
// it (realtime:unsubscribe); the host fans 'realtime:event' messages back here.
// Nothing is replayed: a widget that renders state re-reads it with ctx.db.query in
// ctx.onResume, because events published while it was paused are gone.
const realtimeHandlers = new Map();
function realtimeSubscribe(channel, handler){
  if (typeof channel !== 'string' || !channel || typeof handler !== 'function') return () => {};
  let set = realtimeHandlers.get(channel);
  if (!set){ set = new Set(); realtimeHandlers.set(channel, set); parent.postMessage({ __nexow:true, type:'realtime:subscribe', channel: channel }, '*'); }
  set.add(handler);
  let off = false;
  return () => {
    if (off) return; off = true;
    const s = realtimeHandlers.get(channel); if (!s) return;
    s.delete(handler);
    if (s.size === 0){ realtimeHandlers.delete(channel); parent.postMessage({ __nexow:true, type:'realtime:unsubscribe', channel: channel }, '*'); }
  };
}
function realtimeDeliver(m){
  const set = realtimeHandlers.get(m.channel); if (!set) return;
  set.forEach(cb => { try{ cb(m.event, m.payload, m.from || null, typeof m.at === 'number' ? m.at : Date.now()); }catch(e){ console.error(e); } });
}
// ctx.realtime.publish — a member's own message on a channel the manifest opens to
// members. Caps are checked HERE first so the rejection names the problem before
// anything crosses the boundary; the host checks them again and decides whether the
// send applies (signed in, deployed, a member, a members channel) — false otherwise.
function realtimePublish(channel, event, payload){
  if (typeof event !== 'string' || !event || event.length > 64) return Promise.reject(new Error('ctx.realtime.publish: event must be 1–64 characters'));
  let body = null;
  try { const encoded = JSON.stringify(payload === undefined ? null : payload); if (encoded === undefined) throw 0; if (encoded.length > 8192) return Promise.reject(new Error('ctx.realtime.publish: payload exceeds 8192 bytes')); body = JSON.parse(encoded); }
  catch (e) { return Promise.reject(new Error('ctx.realtime.publish: payload must be JSON-serializable')); }
  return appRpc('realtime:publish', { channel: channel, event: event, payload: body });
}
// ctx.realtime.presence — per-channel roster handlers, the subscribe shape: the FIRST
// handler asks the host to present this viewer (realtime:presence), the LAST removal
// withdraws them (realtime:unpresence). The host pushes 'realtime:roster' on every
// change; a handler added later gets the last roster at once.
const presenceHandlers = new Map();
const presenceLast = new Map();
function realtimePresence(channel, handler){
  if (typeof channel !== 'string' || !channel || typeof handler !== 'function') return () => {};
  let set = presenceHandlers.get(channel);
  if (!set){ set = new Set(); presenceHandlers.set(channel, set); parent.postMessage({ __nexow:true, type:'realtime:presence', channel: channel }, '*'); }
  else if (presenceLast.has(channel)){ const last = presenceLast.get(channel); setTimeout(() => { const s = presenceHandlers.get(channel); if (s && s.has(handler)) { try{ handler(last.slice()); }catch(e){ console.error(e); } } }, 0); }
  set.add(handler);
  let off = false;
  return () => {
    if (off) return; off = true;
    const s = presenceHandlers.get(channel); if (!s) return;
    s.delete(handler);
    if (s.size === 0){ presenceHandlers.delete(channel); presenceLast.delete(channel); parent.postMessage({ __nexow:true, type:'realtime:unpresence', channel: channel }, '*'); }
  };
}
function presenceDeliver(m){
  const set = presenceHandlers.get(m.channel); if (!set) return;
  const members = Array.isArray(m.members) ? m.members : [];
  presenceLast.set(m.channel, members);
  set.forEach(cb => { try{ cb(members.slice()); }catch(e){ console.error(e); } });
}
const realtime = { subscribe: realtimeSubscribe, publish: realtimePublish, presence: realtimePresence };
const data = {
  history: (params) => request('history', params),
  account: (params) => request('account', params),
  positions: (params) => request('positions', params),
  order: (params) => request('order', params),
  closePosition: (params) => request('closePosition', params),
  query: (params) => request('query', params),
  sheet: (params) => request('sheet', params),
  sheetTabs: (params) => request('sheetTabs', params),
  calendar: (params) => request('calendar', params),
  calendarBusy: (params) => request('calendarBusy', params),
  mail: (params) => request('mail', params),
  mailThread: (params) => request('mailThread', params),
  chats: (params) => request('chats', params),
  chatMessages: (params) => request('chatMessages', params),
  collections: (params) => request('collections', params),
  collection: (params) => request('collection', params),
  search: (params) => request('search', params),
  retrieve: (params) => request('retrieve', params),
  scroll: (params) => request('scroll', params),
  count: (params) => request('count', params),
  upsert: (params) => request('upsert', params),
  delete: (params) => request('delete', params),
  feed: (params) => request('feed', params),
  optionsChain: (params) => request('optionsChain', params),
  economy: (params) => request('economy', params),
  venueGet: (params) => request('venueGet', params),
  venueSend: (params) => request('venueSend', params),
  mcpTools: (params) => request('mcpTools', params),
  mcpCall: (params) => request('mcpCall', params),
  scrape: (params) => request('scrape', params),
  customApi: (params) => request('customApi', params),
  http: (params) => request('http', typeof params === 'string' ? { url: params } : params),
  // Fetch a BINARY asset and hand back a blob: URL any loader can consume — a .glb/
  // .gltf model, a .wasm module, a font, a zip. It exists because the two other paths
  // both fail on bytes: ctx.image()/ctx.video() enforce an image/media content-type,
  // and ctx.data.http() decodes as UTF-8, which mangles every invalid sequence into
  // U+FFFD and yields a corrupt file that fails LATER, inside the loader, as a
  // confusing parse error about a file that was perfectly fine.
  asset: async function(params){
    var p = typeof params === 'string' ? { url: params } : (params || {});
    var res = await request('http', { url: p.url, as: 'binary', cacheSeconds: p.cacheSeconds, timeoutMs: p.timeoutMs });
    var b64 = (res && res.base64) || '';
    var raw = atob(b64);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: (res && res.contentType) || 'application/octet-stream' }));
    // Revoked with the widget, not left to the page's lifetime — a widget that
    // re-renders on every tick would otherwise leak one object URL per load.
    cleanups.push(function(){ URL.revokeObjectURL(url); });
    return url;
  },
  subscribe: (params, cb) => {
    const subId = ++subSeq; subs.set(subId, cb);
    parent.postMessage({ __nexow:true, type:'data:subscribe', subId, params }, '*');
    return () => { subs.delete(subId); parent.postMessage({ __nexow:true, type:'data:unsubscribe', subId }, '*'); };
  }
};
const embed = {
  media: (params) => embedRequest('media', params),
  web: (params) => embedRequest('web', params),
  camera: (params) => embedRequest('camera', params || {}),
  pc: (params) => embedRequest('pc', params || {}),
  phone: (params) => embedRequest('phone', params || {}),
  file: (path) => embedRequest('file', typeof path === 'string' ? { path: path } : (path || {})),
  clear: () => embedRequest('clear', {})
};
// ctx.files (v44) — the widget's own uploaded files. Same postMessage-RPC shape as store;
// the host resolves paths against the tree it is running and does every write.
// Surface: ctx.files.list, ctx.files.url, ctx.files.read, ctx.files.pick, ctx.files.save,
// ctx.files.download, ctx.files.remove, ctx.files.open, ctx.files.onChange, ctx.files.onDrop — and
// ctx.embed.file (above) to show one in the host's viewer.
function filesRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'files:request', reqId, method, params }, '*');
  });
}
var FILE_ACCEPT = { image: 'image/*', video: 'video/*', audio: '.mp3,.wav,.m4a,.aac,.ogg,.flac,audio/mpeg', pdf: '.pdf,application/pdf', word: '.docx', excel: '.xlsx,.xls,.csv', text: '.md,.txt,.json', slides: '.pptx' };
var fileObjectUrls = new Map();
var fileChangeCbs = new Set();
var fileDropCbs = new Set();
function filesAccept(a){
  const list = Array.isArray(a) ? a : (typeof a === 'string' && a ? a.split(',') : []);
  return list.map(function(x){ x = String(x).trim(); return FILE_ACCEPT[x] || x; }).filter(Boolean).join(',');
}
function filesBlobUrl(path, bytes, mime){
  const prev = fileObjectUrls.get(path); if (prev) { try { URL.revokeObjectURL(prev); } catch(e){} }
  const u = URL.createObjectURL(new Blob([bytes], { type: mime || '' }));
  fileObjectUrls.set(path, u);
  return u;
}
const files = {
  list: () => filesRequest('list', {}),
  url: (path) => filesRequest('url', { path: String(path || '') }).then(function(r){
    if (r && typeof r.url === 'string') return r.url;
    if (r && r.bytes) return filesBlobUrl(String(path), r.bytes, r.mime);
    throw new Error('ctx.files.url: no file at ' + path);
  }),
  read: (path, opts) => filesRequest('read', { path: String(path || '') }).then(function(r){
    const as = opts && opts.as;
    if (!r || !r.bytes) throw new Error('ctx.files.read: no file at ' + path);
    if (as === 'text') return new TextDecoder().decode(r.bytes);
    if (as === 'blob') return new Blob([r.bytes], { type: r.mime || '' });
    return r.bytes;
  }),
  pick: (opts) => new Promise(function(resolve, reject){
    opts = opts || {};
    const input = document.createElement('input');
    input.type = 'file';
    if (opts.multiple) input.multiple = true;
    const accept = filesAccept(opts.accept);
    if (accept) input.accept = accept;
    input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
    (document.body || document.documentElement).appendChild(input);
    let done = false;
    function finish(list){
      if (done) return; done = true; input.remove();
      if (!list.length) { resolve([]); return; }
      filesRequest('add', { files: list }).then(resolve, reject);
    }
    input.addEventListener('change', function(){ finish(input.files ? Array.from(input.files) : []); }, { once: true });
    input.addEventListener('cancel', function(){ finish([]); }, { once: true });
    input.click();
  }),
  save: (path, data, opts) => {
    let blob;
    if (data instanceof Blob) blob = data;
    else if (typeof data === 'string') blob = new Blob([data], { type: 'text/plain' });
    else blob = new Blob([data]);
    return filesRequest('save', { path: String(path || ''), blob: blob, name: opts && opts.name ? String(opts.name) : '' });
  },
  // Save a file on the VIEWER's device (owner or not; nothing is written to the widget).
  // This frame cannot download anything itself — no allow-downloads — so the bytes go
  // up and the host saves them (~/widgets/fileDownload). Call it from a click handler:
  // when the work after the click outlasts the browser's patience, the host shows a
  // "Save" button instead. Resolves { saved, offered }.
  download: (name, data, opts) => {
    const type = opts && opts.type ? String(opts.type) : '';
    let blob;
    if (data instanceof Blob) blob = type && !data.type ? new Blob([data], { type: type }) : data;
    else if (typeof data === 'string') blob = new Blob([data], { type: type || 'text/plain;charset=utf-8' });
    else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) blob = new Blob([data], { type: type || 'application/octet-stream' });
    else return Promise.reject(new Error('ctx.files.download(name, data): data must be a Blob, ArrayBuffer, typed array or string.'));
    return filesRequest('download', { name: String(name || 'download'), blob: blob });
  },
  remove: (path) => filesRequest('remove', { path: String(path || '') }),
  content: (path) => filesRequest('content', { path: String(path || '') }),
  open: (path, opts) => filesRequest('open', { path: String(path || ''), edit: !!(opts && opts.edit) }),
  onChange: (cb) => { fileChangeCbs.add(cb); return () => fileChangeCbs.delete(cb); },
  onDrop: (cb) => {
    fileDropCbs.add(cb);
    if (fileDropCbs.size === 1) filesRequest('dropTarget', { on: true }).catch(function(){});
    return () => {
      if (!fileDropCbs.delete(cb)) return;
      if (!fileDropCbs.size) filesRequest('dropTarget', { on: false }).catch(function(){});
    };
  }
};
`
