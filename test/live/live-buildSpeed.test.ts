// @vitest-environment node
//
// How long a real build takes, and whether what comes out works, across builder settings.
//
// The numbers behind the builder's defaults (model, effort, front door). Timed side by side in
// one interleaved run, because service speed drifts by the hour and a number from yesterday
// says nothing against a number from now. It spends real money, so it is gated three times and
// stops itself at a budget.
//
// The quality gates are the ones live-codegen.test.ts applies: lint, the docs contract, linking
// and a real boot in headless Chrome, plus a screenshot per build to compare by eye. They are
// not an eval: a widget that boots and paints can still be a poor widget, and data calls fail
// by design in the boot page. Read the screenshots before calling a setting better.
//
//   NEXOW_LIVE=1 NEXOW_SPEED_TEST=1 NEXOW_SPEED_OUT=/some/dir \
//   NEXOW_WIDGET_APPS_ENGINE=node NUXT_WIDGET_APPS_SIGNING_KEY=test \
//   NUXT_OPENROUTER_API_KEY=$(grep -m1 ^NUXT_OPENROUTER_API_KEY= .env | cut -d= -f2-) \
//     bunx vitest run test/live/live-buildSpeed.test.ts
//
// NEXOW_SPEED_BUDGET_USD overrides the stop (default 15). NEXOW_SPEED_SETTINGS and
// NEXOW_SPEED_PROMPTS are comma lists that narrow the matrix by id.

import { describe, it } from 'vitest'
import { platformClient } from '~~/server/utils/platformAi'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WIDGET_CHAT_SYSTEM, buildChatTurnParts, buildVerifierLint, lintWidgetCode } from '~/codegen/widgetPrompt'
import { lintWidgetDocs } from '~/widgets/docs'
import { WIDGET_CHAT_TOOLS, runWidgetToolLoop } from '~/codegen/widgetToolLoop'
import { createRepoDraft, isRepoTool } from '~/codegen/repoDraft'
import { formatProbeFailure, formatProbeResult, probeRequestFrom } from '~/codegen/probe'
import { costCents } from '~/codegen/credits'
import { PLANNER_MODEL, isGreenfieldTree } from '~/codegen/turnPlanner'
import { createTurnTimer, type TurnTimings } from '~/codegen/turnTimings'
import { addUsage, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { openHttpFetch } from '~~/server/utils/openHttp'
import { preflightBackend } from '~~/server/utils/widgetApps/preflight'
import { entryCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { LIVE } from './liveHelpers'

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const KEY = process.env.NUXT_OPENROUTER_API_KEY
const CAN_RUN = LIVE && process.env.NEXOW_SPEED_TEST === '1' && !!KEY && existsSync(CHROME)
const BUDGET_USD = Number(process.env.NEXOW_SPEED_BUDGET_USD || 15)
const OUT = process.env.NEXOW_SPEED_OUT || mkdtempSync(join(tmpdir(), 'nexow-speed-'))
/** No build may run longer than this: a hung one must not eat the whole session. */
const BUILD_CAP_MS = 15 * 60_000

interface Setting { id: string; model: string; effort?: string; planner: boolean }
const SETTINGS: Setting[] = [
  // What is in production today.
  { id: 'today', model: 'claude-sonnet-4-6', planner: false },
  { id: 'sonnet46-medium', model: 'claude-sonnet-4-6', effort: 'medium', planner: true },
  { id: 'sonnet55-medium', model: 'claude-sonnet-5-5', effort: 'medium', planner: true },
  { id: 'opus55-medium', model: 'claude-opus-5-5', effort: 'medium', planner: true }
]

const CLOCK = `export async function render(ctx) {
  const el = ctx.mount
  el.innerHTML = '<div style="font:600 28px system-ui;padding:16px" id="t"></div>'
  const t = el.querySelector('#t')
  const tick = () => { t.textContent = new Date().toLocaleTimeString() }
  tick()
  const id = setInterval(tick, 1000)
  ctx.onCleanup(() => clearInterval(id))
}
`

interface Prompt { id: string; text: string; code?: string }
const PROMPTS: Prompt[] = [
  { id: 'dashboard', text: 'Build a crypto market dashboard with four panels: a BTC price chart with 1h and 1d toggles, a table of the top 10 coins, a fear and greed gauge, and a news feed. Use free keyless public APIs.' },
  { id: 'game', text: 'Build a small original arcade game: steer a comet with the arrow keys to collect stars and dodge asteroids. It needs levels that get harder, a score, lives, a pause screen, and a saved high score list.' },
  { id: 'backend', text: 'Build a team poll app. Anyone signed in can create a poll and vote once, results update live for everyone, a scheduled job closes polls after 24 hours, and there is a public API that returns the results of a poll.' },
  { id: 'edit', text: 'Add the date on a line under the time, and a button that toggles between 12 and 24 hour format.', code: CLOCK },
  { id: 'question', text: 'What does this widget do, and how often does it update?', code: CLOCK }
]

function pick<T extends { id: string }>(all: T[], env: string | undefined): T[] {
  const wanted = (env ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return wanted.length ? all.filter((x) => wanted.includes(x.id)) : all
}

interface Result {
  setting: string
  prompt: string
  model: string
  ok: boolean
  error?: string
  wallMs: number
  timings: TurnTimings
  ack: string
  plan: { title: string; agents: string[] } | null
  agents: number
  /** Model time the lanes spent in total, against the wall clock. */
  laneMs: number
  rounds: number
  usage: TokenUsage
  usd: number
  files: string[]
  lines: number
  lint: string[]
  docs: string[]
  preflight: string[]
  link: string
  boot: string
  reply: string
}

let spentUsd = 0

async function runOne(prompt: Prompt, setting: Setting): Promise<Result> {
  const client = platformClient(KEY!)
  const previous = prompt.code ? { code: prompt.code } : { code: '' }
  const seed = versionFiles(previous)
  const draft = createRepoDraft(seed)
  const { stable, volatile } = buildChatTurnParts({ text: prompt.text, previousCode: previous.code, previousFiles: seed, providers: [], docIndex: [] })
  let files: WidgetFile[] | null = null
  let ack = ''
  let reply = ''
  let plan: Result['plan'] = null
  let rounds = 0
  let usage = zeroUsage()
  let usd = 0
  const preflightIssues: string[] = []
  const laneEnds = new Map<string, number>()
  const started = Date.now()
  const timer = createTurnTimer(started)
  const ac = new AbortController()
  const cap = setTimeout(() => ac.abort(), BUILD_CAP_MS)

  const executeTool = async (name: string, input: Record<string, unknown>, ctx?: { agent?: string }): Promise<string> => {
    if (name === 'probe_url') {
      try {
        return formatProbeResult(await openHttpFetch(probeRequestFrom(input)))
      } catch (err) {
        return formatProbeFailure(err)
      }
    }
    if (isRepoTool(name)) {
      const before = draft.revision
      const result = draft.apply(name, input, ctx?.agent)
      if (draft.revision !== before) files = draft.snapshot()
      return result
    }
    return `This tool is not available in this run: ${name}`
  }

  let error: string | undefined
  try {
    reply = await runWidgetToolLoop({
      client: client as never,
      model: setting.model,
      maxTokens: 64_000,
      thinking: true,
      effort: setting.effort,
      system: WIDGET_CHAT_SYSTEM,
      userContent: '',
      history: [{ role: 'user', content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] }, { role: 'user', content: volatile }],
      tools: WIDGET_CHAT_TOOLS,
      maxRounds: 40,
      executeTool: executeTool as never,
      timer,
      planner: setting.planner ? { userText: prompt.text, files: seed, greenfield: isGreenfieldTree(seed), billingModel: setting.model } : undefined,
      onAck: (d) => { ack += d },
      onPlan: (p) => { plan = { title: p.title, agents: p.agents.map((a) => `${a.title}: ${a.files.join(', ')}`) } },
      agents: { deadlineAt: started + BUILD_CAP_MS },
      signal: ac.signal,
      onAgent: (e) => { if (e.state !== 'working' && e.ms) laneEnds.set(e.id, e.ms) },
      onUsage: (u) => {
        rounds++
        usage = addUsage(usage, u)
        // cents per MTok → dollars. The planner's usage already arrives in this model's terms.
        usd += costCents(u, setting.model) / 1e8
        if (spentUsd + usd >= BUDGET_USD) ac.abort()
      },
      verify: {
        lint: buildVerifierLint(),
        snapshot: () => (files ? { code: entryCode({ files }), files } : null),
        maxRepairRounds: 2,
        preflight: async (tree) => {
          const issues = await preflightBackend({ files: tree, env: null, runId: `speed-${Date.now().toString(36)}` })
          preflightIssues.push(...issues)
          return issues
        }
      },
      onDelta: () => {}
    })
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    clearTimeout(cap)
  }
  spentUsd += usd

  // Assigned inside the tool executor, which control flow does not see.
  const tree = (files as WidgetFile[] | null) ?? []
  // Kept for reading afterwards, and for checking again if a gate here turns out to be wrong.
  writeFileSync(join(OUT, `${prompt.id}--${setting.id}.json`), JSON.stringify(tree, null, 2))
  const code = tree.length ? entryCode({ files: tree }) : ''
  const shot = join(OUT, `${prompt.id}--${setting.id}`)
  const link = tree.length ? linkWidgetFiles(tree) : null
  return {
    setting: setting.id,
    prompt: prompt.id,
    model: setting.model,
    ok: !error,
    error,
    wallMs: Date.now() - started,
    timings: timer.snapshot(),
    ack,
    plan,
    agents: laneEnds.size,
    laneMs: [...laneEnds.values()].reduce((a, b) => a + b, 0),
    rounds,
    usage,
    usd,
    files: tree.map((f) => f.path),
    lines: tree.reduce((n, f) => n + f.code.split('\n').length, 0),
    lint: tree.length ? lintWidgetCode(code, undefined, tree) : [],
    docs: tree.length ? lintWidgetDocs(tree) : [],
    preflight: preflightIssues,
    link: !link ? 'no files' : link.ok ? 'ok' : link.error,
    boot: tree.length ? boot(tree, shot) : 'no files',
    reply
  }
}

function boot(files: WidgetFile[], shot: string): string {
  const link = linkWidgetFiles(files)
  if (!link.ok) return `LINK-ERR: ${link.error}`
  const { entryUrl, imports } = link.linked
  const map = imports ? `<script type="importmap">${JSON.stringify({ imports })}</script>` : ''
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#111;color:#eee"><div id="host" style="width:900px;height:640px;position:relative;overflow:hidden"></div><pre id="out" style="display:none">PENDING</pre>
${map}
<script type="module">
const out = document.getElementById('out')
const noNet = async () => { throw new Error('no network in this check') }
// Mirrors buildWidgetCtx() in app/widgets/sandbox.ts, with data calls failing on purpose.
const ctx = {
  mount: document.getElementById('host'),
  theme: { dark: true, colors: { background: '#111', text: '#eee', grid: '#333', up: '#0a0', down: '#a00', accent: '#6cf' } },
  onThemeChange: () => () => {}, onResume: () => () => {}, onPause: () => () => {},
  data: { http: noNet, customApi: noNet, query: noNet, candles: noNet, quote: noNet },
  embed: { clear: () => {} },
  store: { put: async () => true, get: async () => null, list: async () => [], delete: async () => true },
  state: {}, setState: () => {},
  emit: () => {}, on: () => () => {},
  image: (u) => u, video: (u) => u, audio: (u) => u,
  map: {}, user: null, usage: {}, room: null, wallet: null,
  backend: { call: async () => null },
  db: { query: async () => ({ rows: [], cursor: null }) },
  app: { me: async () => null, join: async () => false },
  realtime: { subscribe: () => () => {}, publish: async () => false, presence: () => () => {} },
  onCleanup: () => {}
}
try {
  const mod = await import(${JSON.stringify(entryUrl)})
  if (typeof mod.render !== 'function') throw new Error('entry exports no render()')
  await mod.render(ctx)
  await new Promise((r) => setTimeout(r, 300))
  out.textContent = ctx.mount.innerHTML.trim().length > 0 ? 'BOOT-OK' : 'BOOT-EMPTY: render() painted nothing'
} catch (e) {
  out.textContent = 'BOOT-ERR: ' + (e && e.stack ? e.stack : String(e))
}
</script>`
  const file = join(mkdtempSync(join(tmpdir(), 'nexow-speed-boot-')), 'boot.html')
  writeFileSync(file, page)
  const flags = ['--headless=new', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=4000']
  try {
    execFileSync(CHROME, [...flags, '--window-size=900,640', `--screenshot=${shot}.png`, `file://${file}`], { timeout: 60_000, stdio: 'ignore' })
  } catch { /* the verdict below is what counts */ }
  const dom = execFileSync(CHROME, [...flags, '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 })
  return (/<pre id="out"[^>]*>([\s\S]*?)<\/pre>/.exec(dom)?.[1] ?? 'NO-OUTPUT').trim().slice(0, 400)
}

const seconds = (ms?: number) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)}s` : '–')

function summary(results: Result[]): string {
  const rows = results.map((r) => [
    r.prompt, r.setting, seconds(r.timings.ack ?? r.timings.firstText ?? r.timings.firstByte), seconds(r.timings.firstAgent), seconds(r.wallMs),
    `${r.agents}`, seconds(r.laneMs), `$${r.usd.toFixed(3)}`, `${r.files.length}f/${r.lines}l`,
    r.lint.length ? `${r.lint.length} lint` : 'clean', r.boot.startsWith('BOOT-OK') ? 'boots' : r.boot === 'no files' ? '–' : 'FAILS', r.ok ? '' : `ERR ${r.error}`
  ])
  const head = ['prompt', 'setting', 'first words', 'first agent', 'total', 'agents', 'agent time', 'cost', 'output', 'lint', 'boot', '']
  return [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n')
}

describe.runIf(CAN_RUN)('live: build speed across settings', () => {
  it('times each prompt under each setting, interleaved', { timeout: 6 * 60 * 60_000 }, async () => {
    mkdirSync(OUT, { recursive: true })
    const settings = pick(SETTINGS, process.env.NEXOW_SPEED_SETTINGS)
    const prompts = pick(PROMPTS, process.env.NEXOW_SPEED_PROMPTS)
    const results: Result[] = []
    const save = () => {
      writeFileSync(join(OUT, 'results.json'), JSON.stringify({ planner: PLANNER_MODEL, spentUsd, results }, null, 2))
      writeFileSync(join(OUT, 'results.md'), `Spent $${spentUsd.toFixed(2)} of $${BUDGET_USD}.\n\n${summary(results)}\n`)
    }
    for (const [p, prompt] of prompts.entries()) {
      // Rotated per prompt, so no setting always runs first (and reads a cold cache) or last.
      const order = settings.map((_, i) => settings[(i + p) % settings.length]!)
      for (const setting of order) {
        if (spentUsd >= BUDGET_USD) {
          console.warn(`[speed] budget reached at $${spentUsd.toFixed(2)}: stopping before ${prompt.id}/${setting.id}`)
          save()
          return
        }
        const result = await runOne(prompt, setting)
        results.push(result)
        console.info(`[speed] ${prompt.id}/${setting.id}: ${seconds(result.wallMs)}, $${result.usd.toFixed(3)}, ${result.boot.slice(0, 60)}${result.error ? `, ERR ${result.error}` : ''}`)
        save()
      }
    }
  })
})
