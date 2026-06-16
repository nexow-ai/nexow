<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ClosePositionParams, DataParams, OrderParams, WidgetTheme } from '~/utils/widgetContract'
import type { WidgetLogEntry } from '~/utils/widgetDb'
import { PROVIDERS, defaultProviderFor, type ProviderConnection } from '~/utils/providers'
import { useConnectors } from '~/composables/useConnectors'

const props = defineProps<{ code: string }>()

// Right-clicks land inside the sandboxed iframe document, so they can't reach
// the host's DOM. The iframe forwards them and we re-emit in viewport
// coordinates for WidgetBox to open its context menu. The iframe also forwards
// its console output / runtime errors so the host can show them in a log view.
const emit = defineEmits<{
  contextmenu: [{ x: number; y: number }]
  dblclick: []
  log: [WidgetLogEntry]
}>()

const { connections, ensureLoaded } = useConnectors()
onMounted(ensureLoaded)

// Resolve a data request to its provider + the user's connection (if any). The
// host holds the keys; the iframe only ever sees the resulting candles.
function resolve(params: DataParams): { provider: (typeof PROVIDERS)[string]; conn: ProviderConnection | null } {
  const id = params.provider || defaultProviderFor(params.symbol)
  const provider = PROVIDERS[id]
  if (!provider) throw new Error(`Unknown data provider: ${id}`)
  const conn = connections.value[id] ?? null
  if (provider.requiresKey && !conn) throw new Error(`Connect ${provider.name} to use this data`)
  return { provider, conn }
}

// Account / trading: when no provider is named, pick the first connected broker
// that exposes the requested capability (currently OANDA).
type BrokerCapability = 'fetchAccount' | 'fetchPositions' | 'placeOrder' | 'closePosition'

function resolveCapable(
  params: { provider?: string } | undefined,
  capability: BrokerCapability
): { provider: (typeof PROVIDERS)[string]; conn: ProviderConnection | null } {
  if (params?.provider) {
    const { provider, conn } = resolve({ symbol: '', provider: params.provider })
    if (!provider[capability]) throw new Error(`${provider.name} does not support this operation`)
    return { provider, conn }
  }
  for (const id of Object.keys(connections.value)) {
    const provider = PROVIDERS[id]
    if (provider?.[capability]) return { provider, conn: connections.value[id] ?? null }
  }
  throw new Error('Connect a broker (e.g. OANDA) for this operation')
}

const colorMode = useColorMode()
const dark = computed(() => colorMode.value === 'dark')

const theme = computed<WidgetTheme>(() => ({
  dark: dark.value,
  colors: dark.value
    ? { background: '#0a0a0a', text: '#e5e5e5', grid: '#262626', up: '#22c55e', down: '#ef4444', accent: '#3b82f6' }
    : { background: '#ffffff', text: '#171717', grid: '#e5e5e5', up: '#16a34a', down: '#dc2626', accent: '#2563eb' }
}))

const iframeEl = ref<HTMLIFrameElement | null>(null)

// Recreate the iframe (fresh, clean document) whenever the code or theme changes.
const frameKey = computed(() => `${dark.value ? 'd' : 'l'}:${hash(props.code)}`)

function hash(s: string): string {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  return String(h)
}

// Host-side subscriptions for the live iframe, keyed by the iframe's subId.
const hostSubs = new Map<number, () => void>()

function clearSubs() {
  for (const unsub of hostSubs.values()) {
    try {
      unsub()
    } catch {
      // ignore
    }
  }
  hostSubs.clear()
}

function post(msg: Record<string, unknown>) {
  iframeEl.value?.contentWindow?.postMessage({ __nexow: true, ...msg }, '*')
}

function onMessage(e: MessageEvent) {
  if (e.source !== iframeEl.value?.contentWindow) return
  const m = e.data
  if (!m || m.__nexow !== true) return

  if (m.type === 'contextmenu') {
    const rect = iframeEl.value?.getBoundingClientRect()
    emit('contextmenu', { x: (rect?.left ?? 0) + Number(m.x), y: (rect?.top ?? 0) + Number(m.y) })
  } else if (m.type === 'dblclick') {
    emit('dblclick')
  } else if (m.type === 'log') {
    const level = m.level === 'warn' || m.level === 'error' ? m.level : 'log'
    emit('log', { level, message: String(m.message ?? ''), time: Date.now() })
  } else if (m.type === 'error') {
    // Boot/uncaught failure surfaced by the iframe's showError().
    emit('log', { level: 'error', message: String(m.message ?? ''), time: Date.now() })
  } else if (m.type === 'ready') {
    // Fresh document — drop any stale subscriptions and boot the widget.
    clearSubs()
    post({ type: 'init', code: props.code, theme: theme.value })
  } else if (m.type === 'data:request' && m.method === 'history') {
    const params = m.params as DataParams
    Promise.resolve()
      .then(() => {
        const { provider, conn } = resolve(params)
        return provider.fetchHistory(params, conn)
      })
      .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
      .catch((err) => post({ type: 'data:response', reqId: m.reqId, error: String(err?.message ?? err) }))
  } else if (m.type === 'data:request' && (m.method === 'account' || m.method === 'positions')) {
    const params = m.params as { provider?: string } | undefined
    Promise.resolve()
      .then((): Promise<unknown> => {
        if (m.method === 'account') {
          const { provider, conn } = resolveCapable(params, 'fetchAccount')
          return provider.fetchAccount!(conn)
        }
        const { provider, conn } = resolveCapable(params, 'fetchPositions')
        return provider.fetchPositions!(conn)
      })
      .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
      .catch((err) => post({ type: 'data:response', reqId: m.reqId, error: String(err?.message ?? err) }))
  } else if (m.type === 'data:request' && (m.method === 'order' || m.method === 'closePosition')) {
    const params = m.params as (OrderParams & ClosePositionParams) | undefined
    Promise.resolve()
      .then((): Promise<unknown> => {
        if (m.method === 'order') {
          const { provider, conn } = resolveCapable(params, 'placeOrder')
          return provider.placeOrder!(params as OrderParams, conn)
        }
        const { provider, conn } = resolveCapable(params, 'closePosition')
        return provider.closePosition!(params as ClosePositionParams, conn)
      })
      .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
      .catch((err) => post({ type: 'data:response', reqId: m.reqId, error: String(err?.message ?? err) }))
  } else if (m.type === 'data:subscribe') {
    const subId = m.subId as number
    try {
      const params = m.params as DataParams
      const { provider, conn } = resolve(params)
      const unsub = provider.subscribe(params, conn, (candle) =>
        post({ type: 'data:tick', subId, candle })
      )
      hostSubs.set(subId, unsub)
    } catch {
      // Unresolvable subscription (e.g. provider not connected) — history()
      // already surfaced the error to the widget; nothing to stream.
    }
  } else if (m.type === 'data:unsubscribe') {
    const unsub = hostSubs.get(m.subId as number)
    if (unsub) {
      unsub()
      hostSubs.delete(m.subId as number)
    }
  }
}

if (import.meta.client) {
  window.addEventListener('message', onMessage)
}

// When the iframe is recreated (key change), Vue swaps the element — clear the
// old document's host subscriptions; the new document re-handshakes via 'ready'.
watch(frameKey, () => clearSubs())

onBeforeUnmount(() => {
  clearSubs()
  if (import.meta.client) window.removeEventListener('message', onMessage)
})

// The sandbox runs generated (untrusted) code in an opaque origin: it cannot
// reach the parent document, cookies, localStorage, or IndexedDB. All market
// data flows through the postMessage bridge above.
const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:transparent;overflow:hidden}
  #root{width:100%;height:100%}
  *{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,0.35) transparent}
  ::-webkit-scrollbar{width:6px;height:6px}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-thumb{background:rgba(128,128,128,0.35);border-radius:9999px}
  ::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,0.55)}
  ::-webkit-scrollbar-corner{background:transparent}
</style></head><body><div id="root"></div>
<script type="module">
const pending = new Map(); let reqSeq = 0;
const subs = new Map(); let subSeq = 0;
let cleanups = [];
// Forward console output + uncaught errors to the host so it can show a log view.
function fmt(a){ if (typeof a === 'string') return a; if (a instanceof Error) return a.stack || a.message; try { return JSON.stringify(a); } catch(e){ return String(a); } }
function sendLog(level, args){ try { parent.postMessage({ __nexow:true, type:'log', level, message: Array.prototype.map.call(args, fmt).join(' ') }, '*'); } catch(e){} }
['log','info','debug','warn','error'].forEach((name) => {
  const orig = console[name] ? console[name].bind(console) : function(){};
  console[name] = function(){ sendLog(name === 'warn' || name === 'error' ? name : 'log', arguments); orig.apply(null, arguments); };
});
window.addEventListener('error', (e) => { sendLog('error', [e.message + (e.filename ? ' (' + e.filename + ':' + e.lineno + ')' : '')]); });
window.addEventListener('unhandledrejection', (e) => { sendLog('error', ['Unhandled rejection: ' + fmt(e.reason)]); });
function request(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'data:request', reqId, method, params }, '*');
  });
}
const data = {
  history: (params) => request('history', params),
  account: (params) => request('account', params),
  positions: (params) => request('positions', params),
  order: (params) => request('order', params),
  closePosition: (params) => request('closePosition', params),
  subscribe: (params, cb) => {
    const subId = ++subSeq; subs.set(subId, cb);
    parent.postMessage({ __nexow:true, type:'data:subscribe', subId, params }, '*');
    return () => { subs.delete(subId); parent.postMessage({ __nexow:true, type:'data:unsubscribe', subId }, '*'); };
  }
};
function showError(err){
  const root = document.getElementById('root'); root.innerHTML='';
  const pre = document.createElement('pre');
  pre.textContent = 'Widget error: ' + (err && err.message ? err.message : String(err));
  pre.style.cssText = 'color:#f87171;font:12px/1.4 ui-monospace,monospace;padding:8px;white-space:pre-wrap;';
  root.appendChild(pre);
  parent.postMessage({ __nexow:true, type:'error', message: String(err && err.message || err) }, '*');
}
async function boot(code, theme){
  cleanups.forEach(fn => { try{ fn(); }catch(e){} }); cleanups = [];
  const root = document.getElementById('root'); root.innerHTML='';
  const ctx = { mount: root, data, theme, onCleanup: (fn) => cleanups.push(fn) };
  try {
    // data: URL module import — works inside an opaque-origin sandboxed iframe
    // (blob: URLs are unreliable there). The module may still import() CDN libs.
    const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code);
    const mod = await import(url);
    if (typeof mod.render !== 'function') throw new Error('Widget module has no render() export');
    await mod.render(ctx);
  } catch(err){ showError(err); }
}
window.addEventListener('message', (e) => {
  const m = e.data; if(!m || m.__nexow !== true) return;
  if (m.type === 'init') boot(m.code, m.theme);
  else if (m.type === 'data:response'){ const p = pending.get(m.reqId); if(!p) return; pending.delete(m.reqId); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); }
  else if (m.type === 'data:tick'){ const cb = subs.get(m.subId); if(cb) cb(m.candle); }
});
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  parent.postMessage({ __nexow:true, type:'contextmenu', x: e.clientX, y: e.clientY }, '*');
});
window.addEventListener('dblclick', () => {
  parent.postMessage({ __nexow:true, type:'dblclick' }, '*');
});
parent.postMessage({ __nexow:true, type:'ready' }, '*');
<\/script></body></html>`
</script>

<template>
  <iframe
    :key="frameKey"
    ref="iframeEl"
    :srcdoc="srcdoc"
    sandbox="allow-scripts"
    class="h-full w-full border-0 bg-transparent"
    title="widget"
  />
</template>
