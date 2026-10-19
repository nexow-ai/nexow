// @vitest-environment node
//
// LIVE end-to-end check of the WIDGET CODE GENERATOR itself.
//
// Every other codegen test in this repo scripts the model: it feeds the tool loop a
// canned stream and asserts the plumbing. That proves the wiring and nothing about
// whether a REAL build comes out runnable — which is exactly the class of bug that
// shipped on 2026-08-30, when multi-file builds linked as a lone index.js and every
// generated widget died with `index.js imports "./lib/x.js" but there is no
// lib/x.js in this widget`. No unit test could fail for that, because each hop was
// individually well-formed; only an actual build, actually linked, actually booted,
// says whether the generator works.
//
// So this file runs the generator for real and then puts the result through the two
// gates a user's browser applies:
//   1. lintWidgetCode over the whole TREE (the static contract check)
//   2. lintWidgetDocs (the documentation contract — a README on every build)
//   3. linkWidgetFiles (the import-map builder — the source of the error above)
//   4. a real boot in headless Chrome through that import map, with a ctx mirroring
//      buildWidgetCtx() in app/widgets/sandbox.ts, asserting render() paints
//
// Scenario B is the reported regression in miniature: a widget stored in the OLD
// single-file schema (`code` only, no `files`) asked to split into modules. That is
// the case that broke, because the server seeded its file tools from a body field
// the client never sent, so `read_file index.js` came back empty and the model
// rewrote an entry whose imports pointed at files it could no longer see.
//
// The tool loop is wired here exactly as server/api/widgets/generate.post.ts wires
// it — same system prompt, same chat tools, same repo draft, same lint, same
// verifier snapshot. If that route's wiring drifts, this test should drift with it.
//
// GATED TWICE, and unlike the rest of test/live this one SPENDS MONEY: it needs
// NEXOW_LIVE=1 *and* an exported NUXT_ANTHROPIC_API_KEY. Vitest does not load .env,
// so the key only reaches this file when someone deliberately exports it. Run with:
//
//   NEXOW_LIVE=1 NUXT_ANTHROPIC_API_KEY=$(grep -m1 ^NUXT_ANTHROPIC_API_KEY= .env | cut -d= -f2-) \
//     bunx vitest run test/live/live-codegen.test.ts
//
// It also needs a Chrome binary (CHROME_PATH, or /usr/bin/google-chrome) — the same
// system Chrome starter/scripts/smoke.ts uses. The repo deliberately has no
// puppeteer dependency, so the boot runs through `--headless --dump-dom`.

import { describe, it, expect } from 'vitest'
import Anthropic from '@anthropic-ai/sdk'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLAN_MODE_ADDENDUM, WIDGET_CHAT_SYSTEM, buildVerifierLint, lintWidgetCode } from '~/codegen/widgetPrompt'
import { lintWidgetDocs } from '~/widgets/docs'
import { runWidgetToolLoop, WIDGET_CHAT_TOOLS, type ChatTurn } from '~/codegen/widgetToolLoop'
import { createRepoDraft, isRepoTool } from '~/codegen/repoDraft'
import { formatProbeFailure, formatProbeResult, probeRequestFrom, unprobedHttpUrls, unprobedTreeWarning, writeWidgetToolResult } from '~/codegen/probe'
import type { AgentActivity } from '~/codegen/activity'
import type { TokenUsage } from '~/codegen/usage'
import { openHttpFetch } from '~~/server/utils/openHttp'
import { ENTRY_PATH, entryCode, scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { DEFAULT_CODEGEN_MODEL } from '~/codegen/config'
import { LIVE } from './liveHelpers'

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const KEY = process.env.NUXT_ANTHROPIC_API_KEY
const CAN_RUN = LIVE && !!KEY && existsSync(CHROME)

/** A build turn is a handful of model round-trips; give it real headroom. */
const BUILD = { timeout: 300_000 } as const

/**
 * A widget as the OLD schema stored it: one module, no `files` key anywhere. This is
 * what an account created before multi-file repos still has in user_docs today.
 */
const LEGACY_MONOLITH = `export async function render(ctx) {
  const el = ctx.mount
  const pad = (n) => String(n).padStart(2, '0')
  function fmt(d) {
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
  }
  function tone(d) {
    const h = d.getHours()
    if (h < 6) return 'night'
    if (h < 12) return 'morning'
    if (h < 18) return 'afternoon'
    return 'evening'
  }
  el.innerHTML = '<div style="font:600 28px system-ui;padding:16px"><div id="t"></div><div id="p" style="font-size:13px;opacity:.7"></div></div>'
  const t = el.querySelector('#t')
  const p = el.querySelector('#p')
  function tick() {
    const d = new Date()
    t.textContent = fmt(d)
    p.textContent = tone(d)
  }
  tick()
  const id = setInterval(tick, 1000)
  ctx.onCleanup(() => clearInterval(id))
}
`

interface BuildResult {
  files: WidgetFile[]
  code: string
  tools: string[]
  /** Every tool call, with the subagent lane that made it (absent = the builder). */
  calls: { name: string; agent?: string }[]
  /** Subagent lifecycle, last state per lane. */
  agents: AgentActivity[]
  todos: number
  /** The last round's prose (what the user reads). */
  text: string
  usage: { round: number; agent?: string; usage: TokenUsage }[]
}

/**
 * Run one real build turn through the shared tool loop, wired the way the platform
 * route wires it. `previousCode`/`previousFiles` seed the repo draft — the same seed
 * the BYOK executor builds from `previousFiles` and the sweep reads from user_docs.
 */
async function build(
  message: string,
  previous: { code: string, files?: WidgetFile[] },
  opts: { plan?: boolean; agents?: boolean } = {}
): Promise<BuildResult> {
  const client = new Anthropic({ apiKey: KEY })
  const draft = createRepoDraft(versionFiles({ code: previous.code, files: previous.files }))
  const probedUrls = new Set<string>()
  let probeWarned = false
  let capturedCode: string | null = null
  let capturedFiles: WidgetFile[] | null = null
  const tools: string[] = []
  const calls: BuildResult['calls'] = []
  const agents = new Map<string, AgentActivity>()
  const usage: BuildResult['usage'] = []
  let todos = 0
  let text = ''

  const executeTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'probe_url') {
      // Same fetch path as the route (and the runtime ctx.data.http proxy).
      const req = probeRequestFrom(input)
      probedUrls.add(req.url)
      try {
        return formatProbeResult(await openHttpFetch(req))
      } catch (err) {
        return formatProbeFailure(err)
      }
    }
    if (isRepoTool(name)) {
      const before = draft.revision
      const result = draft.apply(name, input)
      if (draft.revision !== before) {
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
      }
      if (draft.revision === before) return result
      const unprobed = unprobedHttpUrls(scannableCode({ files: draft.snapshot() }), probedUrls)
      const warn = unprobedTreeWarning(unprobed, probeWarned)
      if (!warn) return result
      probeWarned = true
      return `${result}\n\n${warn}`
    }
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) {
        const before = draft.revision
        const refusal = draft.apply('write_file', { path: ENTRY_PATH, content: code })
        if (draft.revision === before) return refusal
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
      }
      const unprobed = unprobedHttpUrls(code, probedUrls)
      const result = writeWidgetToolResult(unprobed, probeWarned)
      if (unprobed.length) probeWarned = true
      return result
    }
    return `Unsupported tool: ${name}`
  }

  // Plan mode is two halves, like the route: the turn's text says so, the loop refuses writes.
  const history: ChatTurn[] = [{ role: 'user', content: opts.plan ? `${message}\n\n${PLAN_MODE_ADDENDUM}` : message }]
  await runWidgetToolLoop({
    client: client as never,
    model: DEFAULT_CODEGEN_MODEL,
    maxTokens: 16_000,
    thinking: true,
    system: WIDGET_CHAT_SYSTEM,
    userContent: '',
    history,
    tools: [...WIDGET_CHAT_TOOLS],
    maxRounds: 6,
    executeTool,
    plan: opts.plan,
    agents: opts.agents ? { deadlineAt: Date.now() + 280_000 } : undefined,
    onAgent: (ev) => { agents.set(ev.id, { ...agents.get(ev.id), ...ev }) },
    onTodo: () => { todos++ },
    onUsage: (u, info) => { usage.push({ ...info, usage: u }) },
    onTurnBoundary: () => { text = '' },
    verify: {
      lint: buildVerifierLint(),
      snapshot: () => (capturedFiles ? { code: capturedCode ?? '', files: capturedFiles } : null)
    },
    onToolStart: ({ name, input, agent }) => {
      calls.push({ name, agent })
      if (agent) return
      const path = (input as { path?: string }).path
      tools.push(path ? `${name} ${path}` : name)
    },
    onDelta: (d) => { text += d }
  })

  return { files: capturedFiles ?? [], code: capturedCode ?? '', tools, calls, agents: [...agents.values()], todos, text, usage }
}

/**
 * Boot a tree the way the sandbox does — through the REAL import map of data: URLs
 * that linkWidgetFiles produces — and report what it threw, if anything. A widget
 * that links can still die on its first render; only this catches that.
 */
function boot(files: WidgetFile[]): string {
  const link = linkWidgetFiles(files)
  if (!link.ok) return `LINK-ERR: ${link.error}`
  const { entryUrl, imports } = link.linked
  const map = imports ? `<script type="importmap">${JSON.stringify({ imports })}</script>` : ''
  const page = `<!doctype html><meta charset="utf-8"><body><div id="host"></div><pre id="out">PENDING</pre>
${map}
<script type="module">
const out = document.getElementById('out')
const cleanups = []
const noNet = async () => { throw new Error('no network in this check') }
// Mirrors buildWidgetCtx() in app/widgets/sandbox.ts.
const ctx = {
  mount: document.getElementById('host'),
  theme: { dark: false, colors: { background: '#fff', text: '#111', grid: '#eee', up: '#0a0', down: '#a00', accent: '#06c' } },
  onThemeChange: () => () => {},
  onResume: () => () => {},
  data: { http: noNet, customApi: noNet, query: noNet, candles: noNet, quote: noNet },
  embed: { clear: () => {} },
  store: { get: async () => undefined, set: async () => {} },
  state: {}, setState: () => {},
  emit: () => {}, on: () => () => {},
  image: (u) => u, video: (u) => u, audio: (u) => u,
  map: {}, user: null, usage: {}, room: null, wallet: null,
  onCleanup: (fn) => cleanups.push(fn)
}
try {
  const mod = await import(${JSON.stringify(entryUrl)})
  if (typeof mod.render !== 'function') throw new Error('entry exports no render()')
  await mod.render(ctx)
  await new Promise((r) => setTimeout(r, 300))
  const painted = ctx.mount.innerHTML.trim().length > 0
  for (const fn of cleanups) fn()
  out.textContent = painted ? 'BOOT-OK' : 'BOOT-EMPTY: render() painted nothing'
} catch (e) {
  out.textContent = 'BOOT-ERR: ' + (e && e.stack ? e.stack : String(e))
}
</script>`
  const file = join(mkdtempSync(join(tmpdir(), 'nexow-codegen-boot-')), 'boot.html')
  writeFileSync(file, page)
  const dom = execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--virtual-time-budget=4000', '--dump-dom', `file://${file}`
  ], { encoding: 'utf8', timeout: 60_000 })
  return (/<pre id="out">([\s\S]*?)<\/pre>/.exec(dom)?.[1] ?? 'NO-OUTPUT').trim()
}

/** Every gate a generated tree has to clear before a user sees it working. */
function expectClean(result: BuildResult) {
  // More than one file, or the build never exercised the multi-file path at all and
  // a green result here would mean nothing.
  expect(result.files.length, `tools: ${result.tools.join(', ')}`).toBeGreaterThan(1)
  expect(result.files[0]?.path).toBe(ENTRY_PATH)
  expect(lintWidgetCode(result.code, undefined, result.files)).toEqual([])
  // Documentation is part of the contract, not a nicety: every build writes a README and
  // files any other markdown under docs/. This is the only test that can catch the model
  // ignoring that — every other codegen test scripts the model's tool calls.
  expect(lintWidgetDocs(result.files)).toEqual([])

  const link = linkWidgetFiles(result.files)
  // The exact failure the users reported: an entry importing a file the linked
  // widget does not contain.
  expect(link.ok ? null : link.error).toBeNull()

  expect(boot(result.files)).toBe('BOOT-OK')
}

describe.runIf(CAN_RUN)('live: the widget generator produces runnable multi-file widgets', () => {
  it('builds a new multi-file widget that lints, links and boots', BUILD, async () => {
    const result = await build(
      'Build a small offline clock widget. Put the time-formatting helpers in '
      + 'lib/format.js and the colour palette in lib/theme.js, and import both from '
      + 'index.js. No network calls. Keep it short.',
      { code: '' }
    )
    expect(result.files.some((f) => f.path.startsWith('lib/'))).toBe(true)
    expectClean(result)
  })

  // The reported regression: an old single-file widget split into modules. The
  // model must be able to READ the existing entry (the draft is seeded from
  // `previousCode`) or it writes imports for files that were never carried over.
  it('splits a legacy single-file widget into modules that link and boot', BUILD, async () => {
    const result = await build(
      'Refactor this widget into modules: move the time formatting into '
      + 'lib/format.js and the part-of-day logic into lib/tone.js, and import them '
      + 'from index.js. Keep the behaviour identical. No network calls.',
      { code: LEGACY_MONOLITH }
    )
    // It had to read the old module to preserve behaviour — proof the draft was
    // seeded, which is the hop that was empty when this broke.
    expect(result.tools.some((t) => t.startsWith('read_file') || t.startsWith('list_files'))).toBe(true)
    expectClean(result)
  })
})

// The conversation-mode features a scripted stream cannot vouch for: that the REAL model
// plans without touching files when asked to, and that a research agent actually spawns,
// verifies an endpoint, and rides the builder's cached prefix (the reason it is cheap).
describe.runIf(CAN_RUN)('live: plan mode and research agents', () => {
  it('plans in plan mode: a checklist and the Build it / Adjust choice, no files', BUILD, async () => {
    const result = await build(
      'Plan a widget that charts today\'s earthquakes by magnitude from '
      + 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson. Keep the plan short.',
      { code: '' },
      { plan: true }
    )
    expect(result.files, `tools: ${result.tools.join(', ')}`).toEqual([])
    expect(result.todos).toBeGreaterThan(0)
    expect(result.text).toMatch(/Options:\s*Build it\s*·\s*Adjust/)
  })

  it('delegates research to an agent that probes the endpoint and reuses the cached prefix', BUILD, async () => {
    const result = await build(
      'Before anything else, call run_agent with role research to verify the response shape of '
      + 'https://api.coinbase.com/v2/prices/BTC-USD/spot. Do not write any files: reply with the '
      + 'verified field names in one sentence.',
      { code: '' },
      { agents: true }
    )
    const research = result.agents.find((a) => a.role === 'research')
    expect(research, `calls: ${result.calls.map((c) => (c.agent ? `${c.agent}:${c.name}` : c.name)).join(', ')}`).toBeDefined()
    expect(research!.state).toBe('done')
    expect(result.calls.some((c) => c.agent === research!.id && c.name === 'probe_url')).toBe(true)
    // The child's first request reads the builder's cached tools + system from the cache.
    const childFirst = result.usage.find((u) => u.agent === research!.id)
    expect(childFirst?.usage.cacheReadTokens ?? 0).toBeGreaterThan(10_000)
    expect(result.files).toEqual([])
  })
})
