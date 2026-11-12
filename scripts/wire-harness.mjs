#!/usr/bin/env node
/**
 * WIRE HARNESS — drive the real inter-widget wiring in a real browser.
 *
 *   node scripts/wire-harness.mjs            # PASS/FAIL per scenario, non-zero on failure
 *   node scripts/wire-harness.mjs --headful  # watch it happen
 *   node scripts/wire-harness.mjs --keep     # leave the build in .wire/ to poke at
 *
 * WHY THIS EXISTS, AND WHY IT IS NOT A VITEST FILE. A wire's behaviour is a property of
 * a LOOP that crosses four boundaries: widget iframe -> host hub -> wire iframe -> host
 * hub -> widget iframe. The hub's half is unit-tested (test/composables/useWidgetBus),
 * but the other half is a `srcdoc` sandbox document, a `data:` module URL, and real
 * postMessage ordering — none of which exist under happy-dom, and all of which carry
 * the trace tag the loop guard depends on. Every bug this file was written to catch
 * (chains and hubs never propagating; a genuine re-pick swallowed; the first event
 * after creating a wire landing in the boot gap) is invisible to a mocked test and
 * plainly visible here.
 *
 * It builds the ACTUAL sandbox document (`sandboxSrcdoc()`) and the ACTUAL routing hub
 * (`useWidgetBus`) with the repo's own esbuild, then plays the widget-runtime and
 * wire-runtime roles the way `useWidgetBridge` / `LinksRuntime.vue` do — including
 * their queue-until-handshake behaviour, which is part of the contract under test.
 *
 * Needs Chrome and the repo's node_modules. No dev server, no account, no AI spend.
 *
 * See docs/wires.md.
 */

import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const HEADFUL = argv.includes('--headful')
const KEEP = argv.includes('--keep')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'

const outDir = KEEP ? path.join(ROOT, '.wire') : fs.mkdtempSync(path.join(os.tmpdir(), 'nexow-wire-'))
fs.mkdirSync(outDir, { recursive: true })

// ---------------------------------------------------------------- the bundle

// The hub reads the reactive wire list from useLinks (a Nuxt useState composable).
// Swapping just that one module for a plain ref keeps every other line of the hub —
// the routing, the traces, the registries — exactly as the app runs it.
const STUB = `
import { ref } from 'vue'
export const _links = ref([])
export function useLinks() { return { links: _links } }
`
const ENTRY = `
import { sandboxSrcdoc } from '~/widgets/sandbox'
import { useWidgetBus } from '~/composables/links/useWidgetBus'
import { _links } from './stub-links.ts'
const g = globalThis
g.__srcdoc = sandboxSrcdoc()
g.__bus = useWidgetBus()
g.__setLinks = (l) => { _links.value = l }
`

async function bundle() {
  fs.writeFileSync(path.join(outDir, 'stub-links.ts'), STUB)
  fs.writeFileSync(path.join(outDir, 'entry.ts'), ENTRY)
  fs.writeFileSync(path.join(outDir, 'harness.html'), HARNESS_HTML)
  await build({
    entryPoints: [path.join(outDir, 'entry.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    outfile: path.join(outDir, 'bundle.js'),
    alias: {
      '~': path.join(ROOT, 'app'),
      vue: path.join(ROOT, 'node_modules/vue/dist/vue.esm-bundler.js'),
      '~/composables/links/useLinks': path.join(outDir, 'stub-links.ts')
    },
    define: { 'import.meta.client': 'true' },
    logLevel: 'warning'
  })
}

// ------------------------------------------------------------------ the page

const HARNESS_HTML = /* html */ `<!doctype html><meta charset="utf-8"><title>wire harness</title>
<body><pre id="out">running…</pre>
<script src="./bundle.js"></script>
<script>
const bus = window.__bus
const SRCDOC = window.__srcdoc
const descs = []
window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.__nexow !== true) return
  // Matched lazily by live contentWindow, exactly as ~/widgets/hostMessageRouter does:
  // a srcdoc frame replaces its initial about:blank window as it loads.
  const f = descs.find((d) => d.el.contentWindow === e.source)
  if (f) f.onMsg(m)
})
const dataUrl = (code) => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code)

/** Mount one sandbox frame and speak the host side of the init handshake. */
function mount(code, mode) {
  const el = document.createElement('iframe')
  el.setAttribute('sandbox', 'allow-scripts')
  el.style.cssText = 'width:80px;height:40px;border:1px solid #ccc'
  let bootedResolve
  const desc = { el, hook: null, ready: false, queued: [], booted: new Promise((r) => { bootedResolve = r }) }
  desc.onMsg = (m) => {
    if (m.type === 'ready') {
      el.contentWindow.postMessage({ __nexow: true, type: 'init', mode, theme: null, state: {}, user: null, appOrigin: location.origin, entryUrl: dataUrl(code) }, '*')
      desc.ready = true
      for (const msg of desc.queued.splice(0, desc.queued.length)) el.contentWindow.postMessage(msg, '*')
    } else if (m.type === 'boot:done') { bootedResolve() }
    if (desc.hook) desc.hook(m)
  }
  // Mirrors LinksRuntime: an iframe cannot be posted to before its document exists.
  desc.post = (msg) => { desc.ready ? el.contentWindow.postMessage(msg, '*') : desc.queued.push(msg) }
  descs.push(desc)
  el.srcdoc = SRCDOC
  document.body.appendChild(el)
  return desc
}

const received = {}
/** A widget that announces what it receives, and optionally mirrors it back (the
 *  pattern the codegen contract now tells widgets NOT to use — tested because plenty
 *  of already-built widgets do). '__cmd' stands in for a user interaction. */
function widgetCode(id, mirror, asyncMirror) {
  return \`export function render(ctx){
  ctx.on('__cmd', (v) => ctx.emit('symbol', v));
  ctx.on('symbol', (s) => {
    parent.postMessage({__nexow:true,type:'log',level:'log',message:'RECV|\${id}|symbol|'+JSON.stringify(s)},'*');
    \${mirror ? "ctx.emit('symbol', s);" : ''}
    \${asyncMirror ? "setTimeout(() => ctx.emit('symbol', s), 0);" : ''}
  });
  ctx.on('tf', (s) => {
    parent.postMessage({__nexow:true,type:'log',level:'log',message:'RECV|\${id}|tf|'+JSON.stringify(s)},'*');
  });
}\`
}

function collect(desc) {
  return (m) => {
    if (m.type !== 'log') return
    const parts = String(m.message).split('|')
    if (parts[0] !== 'RECV') return
    ;(received[parts[1]] ||= []).push(parts[2] + '=' + parts[3])
  }
}

async function mountWidget(id, mirror, asyncMirror) {
  const d = mount(widgetCode(id, mirror, asyncMirror), 'widget')
  received[id] ||= []
  const log = collect(d)
  d.hook = (m) => {
    // What useWidgetBridge does with these two messages.
    if (m.type === 'bus:emit') bus.publish(id, String(m.topic), m.payload, m.trace || undefined)
    else log(m)
  }
  d.unregister = bus.registerBridge(id, (topic, payload, trace) => d.post({ __nexow: true, type: 'bus:deliver', topic, payload, trace }))
  await d.booted
  return d
}

/** Take a widget's frame away (a parked screen, a workspace switch, a code swap). */
function unmountWidget(d) {
  d.unregister?.()
  d.el.remove()
  descs.splice(descs.indexOf(d), 1)
}

/** LinksRuntime's half: register at SETUP (not on ready) and queue until the frame is up. */
function mountLink(id, code) {
  const d = mount(code, 'link')
  d.hook = (m) => {
    if (m.type === 'link:out') bus.emitFromLink(id, m.to === 'B' ? 'B' : 'A', String(m.topic), m.payload, m.trace || undefined)
  }
  bus.registerLink(id, (from, topic, payload, trace) => d.post({ __nexow: true, type: 'link:in', from, topic, payload, trace }))
  return d
}

/** Pretend the user interacted with this widget. */
function cmd(d, value) { d.post({ __nexow: true, type: 'bus:deliver', topic: '__cmd', payload: value }) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const FWD = \`export function connect(ctx){
  ctx.fromA('symbol', s => ctx.toB('symbol', s));
  ctx.fromB('symbol', s => ctx.toA('symbol', s));
}\`
const FANOUT = \`export function connect(ctx){
  ctx.fromA('symbol', s => { ctx.toB('symbol', s); ctx.toB('tf', '1h'); });
}\`

const wire = (o) => Object.assign({ title: 't', enabled: true, bidirectional: false, versions: [], activeVersionId: null, createdAt: 0, updatedAt: 0 }, o)
const results = []
const check = (name, pass, detail) => results.push((pass ? 'PASS  ' : 'FAIL  ') + name + (detail ? '   ' + detail : ''))
const got = (id, v) => (received[id] || []).includes('symbol="' + v + '"')

async function main() {
  // 1. The base case: one wire, one direction.
  {
    window.__setLinks([wire({ id: 'L1', sourceWidgetId: 'A1', targetWidgetId: 'B1' })])
    const a = await mountWidget('A1'); await mountWidget('B1')
    mountLink('L1', FWD)
    cmd(a, 'BTC'); await sleep(500)
    check('pair: A->B forwards', got('B1', 'BTC'), JSON.stringify(received.B1))
  }
  // 2. A chain. The middle widget does NOT re-emit — the host has to walk the graph.
  {
    window.__setLinks([
      wire({ id: 'L2', sourceWidgetId: 'A2', targetWidgetId: 'B2' }),
      wire({ id: 'L3', sourceWidgetId: 'B2', targetWidgetId: 'C2' })
    ])
    const a = await mountWidget('A2'); await mountWidget('B2'); await mountWidget('C2')
    mountLink('L2', FWD); mountLink('L3', FWD)
    cmd(a, 'ETH'); await sleep(600)
    check('chain: A->B->C reaches C (quiet widget)', got('C2', 'ETH'), 'B=' + JSON.stringify(received.B2) + ' C=' + JSON.stringify(received.C2))
  }
  // 3. Same chain, but the middle widget mirrors. The old value-based guard ate this.
  {
    window.__setLinks([
      wire({ id: 'L4', sourceWidgetId: 'A3', targetWidgetId: 'B3' }),
      wire({ id: 'L5', sourceWidgetId: 'B3', targetWidgetId: 'C3' })
    ])
    const a = await mountWidget('A3'); await mountWidget('B3', true); await mountWidget('C3')
    mountLink('L4', FWD); mountLink('L5', FWD)
    cmd(a, 'SOL'); await sleep(600)
    check('chain: A->B->C reaches C (mirroring widget)', got('C3', 'SOL'), 'C=' + JSON.stringify(received.C3))
  }
  // 4. A hub: two spokes wired to one middle widget, driven from a spoke.
  {
    window.__setLinks([
      wire({ id: 'L6', sourceWidgetId: 'A4', targetWidgetId: 'B4', bidirectional: true }),
      wire({ id: 'L7', sourceWidgetId: 'A4', targetWidgetId: 'C4', bidirectional: true })
    ])
    await mountWidget('A4'); const b = await mountWidget('B4'); await mountWidget('C4')
    mountLink('L6', FWD); mountLink('L7', FWD)
    cmd(b, 'DOGE'); await sleep(700)
    check('hub: B -> A -> C reaches C', got('C4', 'DOGE'), 'A=' + JSON.stringify(received.A4) + ' C=' + JSON.stringify(received.C4))
  }
  // 5. A person picking, on the far side, the value a wire already put there.
  {
    window.__setLinks([wire({ id: 'L8', sourceWidgetId: 'A5', targetWidgetId: 'B5', bidirectional: true })])
    const a = await mountWidget('A5'); const b = await mountWidget('B5')
    mountLink('L8', FWD)
    cmd(a, 'XRP'); await sleep(700)   // long enough to be a click, not an echo
    received.A5.length = 0
    cmd(b, 'XRP'); await sleep(500)
    check('same value picked in B reaches A', got('A5', 'XRP'), 'A=' + JSON.stringify(received.A5))
  }
  // 6. One inbound event, two outbound topics — the visited set is keyed per topic.
  {
    window.__setLinks([wire({ id: 'L9', sourceWidgetId: 'A6', targetWidgetId: 'B6' })])
    const a = await mountWidget('A6'); await mountWidget('B6')
    mountLink('L9', FANOUT)
    cmd(a, 'ADA'); await sleep(500)
    check('wire may emit two topics for one input', got('B6', 'ADA') && (received.B6 || []).includes('tf="1h"'), JSON.stringify(received.B6))
  }
  // 7 & 8. Loop safety, synchronous and asynchronous.
  {
    window.__setLinks([wire({ id: 'L10', sourceWidgetId: 'A7', targetWidgetId: 'B7', bidirectional: true })])
    const a = await mountWidget('A7', true); await mountWidget('B7', true)
    mountLink('L10', FWD)
    cmd(a, 'LTC'); await sleep(900)
    const n = received.A7.length + received.B7.length
    check('bidirectional mirror does not loop', n > 0 && n <= 4, 'deliveries=' + n)
  }
  {
    window.__setLinks([wire({ id: 'L11', sourceWidgetId: 'A8', targetWidgetId: 'B8', bidirectional: true })])
    const a = await mountWidget('A8', false, true); await mountWidget('B8', false, true)
    mountLink('L11', FWD)
    cmd(a, 'AVAX'); await sleep(1300)
    const n = received.A8.length + received.B8.length
    check('async mirror settles', n > 0 && n <= 6, 'deliveries=' + n)
  }
  // 9. The same widget mounted twice (its canvas box and the Stats tab preview).
  {
    window.__setLinks([wire({ id: 'L12', sourceWidgetId: 'A9', targetWidgetId: 'B9' })])
    const a = await mountWidget('A9'); await mountWidget('B9')
    const dup = mount(widgetCode('B9dup'), 'widget')
    received.B9dup = []
    dup.hook = collect(dup)
    bus.registerBridge('B9', (topic, payload, trace) => dup.post({ __nexow: true, type: 'bus:deliver', topic, payload, trace }))
    await dup.booted
    mountLink('L12', FWD)
    cmd(a, 'DOT'); await sleep(500)
    check('every mounted frame of a widget receives', got('B9', 'DOT') && received.B9dup.includes('symbol="DOT"'), 'one=' + JSON.stringify(received.B9) + ' two=' + JSON.stringify(received.B9dup))
  }
  // 10. The very first event, fired while the wire's frame is still booting.
  {
    window.__setLinks([wire({ id: 'L13', sourceWidgetId: 'A10', targetWidgetId: 'B10' })])
    const a = await mountWidget('A10'); await mountWidget('B10')
    mountLink('L13', FWD)   // NOT awaited: connect() is still being imported
    cmd(a, 'FIL')
    await sleep(1000)
    check('event arriving before connect() is not lost', got('B10', 'FIL'), JSON.stringify(received.B10))
  }
  // 11. A widget that had NO frame when its wire fired (parked screen, other workspace)
  //     has to come back showing what the wire set, not what it had before.
  {
    window.__setLinks([wire({ id: 'L14', sourceWidgetId: 'A11', targetWidgetId: 'B11' })])
    const a = await mountWidget('A11')
    mountLink('L14', FWD)
    cmd(a, 'NEAR'); await sleep(500)
    await mountWidget('B11')
    await sleep(300)
    check('late joiner gets the value its wire carried', got('B11', 'NEAR'), JSON.stringify(received.B11))
  }
  // 12. A delivery landing while the target's module is still importing (render() has
  //     not reached ctx.on yet) used to find no handler and vanish.
  {
    window.__setLinks([wire({ id: 'L15', sourceWidgetId: 'A12', targetWidgetId: 'B12' })])
    const a = await mountWidget('A12')
    mountLink('L15', FWD)
    await sleep(400)
    const booting = mountWidget('B12')   // NOT awaited: B is mid-boot
    cmd(a, 'ATOM')
    await booting; await sleep(500)
    check("delivery during the target's boot is not lost", got('B12', 'ATOM'), JSON.stringify(received.B12))
  }
  // 13. A replay is a RESTORE: remounting the middle of A->B->C must not re-fire C, even
  //     when the middle widget mirrors what it is handed.
  {
    window.__setLinks([
      wire({ id: 'L16', sourceWidgetId: 'A13', targetWidgetId: 'B13' }),
      wire({ id: 'L17', sourceWidgetId: 'B13', targetWidgetId: 'C13' })
    ])
    const a = await mountWidget('A13'); const b = await mountWidget('B13', true); await mountWidget('C13')
    mountLink('L16', FWD); mountLink('L17', FWD)
    cmd(a, 'APT'); await sleep(600)
    const cBefore = received.C13.length
    unmountWidget(b)
    received.B13.length = 0
    await mountWidget('B13', true); await sleep(600)
    check('remount replays into the widget but does not re-propagate', got('B13', 'APT') && received.C13.length === cBefore,
      'B=' + JSON.stringify(received.B13) + ' C=' + JSON.stringify(received.C13))
  }
  // 14. After a person changes the receiving widget, ITS value is current: a remount
  //     must not snap it back to what the wire last handed it.
  {
    window.__setLinks([wire({ id: 'L18', sourceWidgetId: 'A14', targetWidgetId: 'B14', bidirectional: true })])
    const a = await mountWidget('A14'); const b = await mountWidget('B14')
    mountLink('L18', FWD)
    cmd(a, 'ARB'); await sleep(600)
    cmd(b, 'OP'); await sleep(600)
    unmountWidget(b)
    received.B14.length = 0
    await mountWidget('B14'); await sleep(400)
    const last = received.B14[received.B14.length - 1]
    check("a remount restores the widget's own latest value", last === 'symbol="OP"', JSON.stringify(received.B14))
  }
  document.getElementById('out').textContent = results.join('\\n')
  window.__done = true
}
main().catch((e) => {
  document.getElementById('out').textContent = 'FAIL  harness crashed: ' + e.message + '\\n' + e.stack
  window.__done = true
})
</script>`

// ----------------------------------------------------------------- the driver

function serve(dir) {
  const srv = http.createServer((req, res) => {
    const file = path.join(dir, req.url === '/' ? 'harness.html' : req.url.split('?')[0])
    if (!file.startsWith(dir)) {
      res.writeHead(403); res.end(); return
    }
    try {
      const body = fs.readFileSync(file)
      res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html' })
      res.end(body)
    } catch {
      res.writeHead(404); res.end('not found')
    }
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port })))
}

/** Minimal CDP client — one Runtime.evaluate poll, no puppeteer dependency. */
async function attach(devtoolsPort) {
  const { default: WebSocket } = await import('ws')
  const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json()
  const page = targets.find((t) => t.type === 'page')
  if (!page) throw new Error('no page target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
  let id = 0
  const pending = new Map()
  ws.on('message', (raw) => {
    const m = JSON.parse(raw)
    const settle = pending.get(m.id)
    if (settle) { pending.delete(m.id); settle(m) }
  })
  const send = (method, params) => new Promise((resolve) => {
    const i = ++id
    pending.set(i, resolve)
    ws.send(JSON.stringify({ id: i, method, params }))
  })
  await send('Runtime.enable')
  return {
    close: () => ws.close(),
    evaluate: async (expression) =>
      (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value
  }
}

async function main() {
  await bundle()
  const { srv, port } = await serve(outDir)
  const profile = path.join(outDir, 'chrome-profile')
  const chrome = spawn(CHROME, [
    ...(HEADFUL ? [] : ['--headless=new']),
    '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    `http://127.0.0.1:${port}/harness.html`
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  // A missing/wrong binary surfaces as an 'error' event, not a throw from spawn();
  // unhandled it takes the process down with a stack trace instead of a usable line.
  let spawnError = null
  chrome.on('error', (err) => { spawnError = err })

  let devtools = ''
  chrome.stderr.on('data', (d) => {
    const m = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(d.toString())
    if (m && !devtools) devtools = m[1]
  })

  const cleanup = () => {
    chrome.kill('SIGKILL')
    srv.close()
    if (!KEEP) fs.rmSync(outDir, { recursive: true, force: true })
  }

  try {
    const started = Date.now()
    while (!devtools && !spawnError && Date.now() - started < 20_000) await new Promise((r) => setTimeout(r, 100))
    if (spawnError) throw new Error(`could not launch ${CHROME}: ${spawnError.message} (set CHROME_PATH)`)
    if (!devtools) throw new Error(`${CHROME} started but never opened a debugging port`)

    const cdp = await attach(devtools)
    let text = null
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (await cdp.evaluate('window.__done === true')) {
        text = await cdp.evaluate('document.getElementById("out").textContent')
        break
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    if (text === null) {
      // Say WHICH scenario hung: everything that finished, then the timeout.
      const partial = await cdp.evaluate('typeof results === "undefined" ? "" : results.join("\\n")')
      cdp.close()
      throw new Error((partial ? partial + '\n' : '') + 'timed out waiting for the harness to finish')
    }
    cdp.close()

    console.log(text)
    const failed = text.split('\n').filter((l) => l.startsWith('FAIL'))
    console.log(`\n${failed.length ? `${failed.length} failing` : 'all scenarios passed'}`)
    process.exitCode = failed.length ? 1 : 0
  } catch (err) {
    console.error(String(err?.message ?? err))
    process.exitCode = 1
  } finally {
    cleanup()
  }
}

main()
