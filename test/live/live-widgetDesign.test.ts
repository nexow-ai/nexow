// @vitest-environment node
//
// LIVE design eval for the widget generator: does a REAL build come out on-theme?
//
// Every request below goes through the real build turn (./codegenHarness), then boots in
// the REAL sandbox document (SANDBOX_SRCDOC: the themed base stylesheet, the --nexow-*
// variables, the bridge) in headless Chrome, once light and once dark, and reads the
// frame's own render audit: low-contrast text, a full-bleed background that ignores the
// theme, boot errors. Plus the static off-theme lint and how much of the theme vocabulary
// (var(--nexow-*), nx-* classes) the code actually uses.
//
// SPENDS MONEY (one build per request). Gated like live-codegen:
//
//   NEXOW_LIVE=1 NUXT_OPENROUTER_API_KEY=$(grep -m1 ^NUXT_OPENROUTER_API_KEY= .env | cut -d= -f2-) \
//     bunx vitest run test/live/live-widgetDesign.test.ts
//
// NEXOW_DESIGN_OUT=<dir> keeps each build as <dir>/<label>.json and REUSES any that are
// already there, so a set of builds (say, from an older prompt) can be re-audited for free.
// The per-widget report lands in <dir>/report.json and the console; NEXOW_DESIGN_SHOTS=1 also
// saves <label>-light.png / <label>-dark.png there for a visual review.

import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectUnthemedStyling } from '~/codegen/widgetPrompt'
import { scannableCode, type WidgetFile } from '~/widgets/files'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox/document'
import { widgetTheme } from '~/widgets/theme'
import { build } from './codegenHarness'
import { LIVE } from './liveHelpers'

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const CAN_RUN = LIVE && !!process.env.NUXT_OPENROUTER_API_KEY && existsSync(CHROME)
const OUT = process.env.NEXOW_DESIGN_OUT || mkdtempSync(join(tmpdir(), 'nexow-design-'))

/** Everyday widgets, offline on purpose: the eval is about looks, not data plumbing. */
export const DESIGN_REQUESTS: Record<string, string> = {
  kpi: 'A revenue KPI widget: total revenue this month, the change versus last month, and a small trend chart. Use realistic sample data, no network.',
  watchlist: 'A crypto watchlist table with symbol, price and 24h change, a dropdown to sort and a search box. Use sample data, no network.',
  todo: 'A todo list: add, complete and delete items.',
  pomodoro: 'A pomodoro timer with start, pause and reset buttons and a completed-sessions counter.',
  converter: 'A unit converter for length, weight and temperature with dropdowns and number inputs.',
  visitors: 'A line chart of website visitors over the last 14 days with a 7D / 14D toggle, using Chart.js. Sample data, no network.',
  calendar: 'A mini calendar for the current month with today highlighted and previous / next month buttons.',
  weather: 'A weather card with current conditions and a 5-day forecast. Use sample data, no network.'
}

interface Audit { booted: boolean, errors: string[], lowContrast: number, offThemeBg: boolean, rendered: boolean }

/** Boot a tree in the real sandbox document under one theme and return the frame's audit. */
function audit(files: WidgetFile[], dark: boolean, shot?: string): Audit {
  const link = linkWidgetFiles(files, 'widget')
  if (!link.ok) return { booted: false, errors: [link.error], lowContrast: 0, offThemeBg: false, rendered: false }
  const init = {
    __nexow: true, type: 'init', mode: 'widget', entryUrl: link.linked.entryUrl, imports: link.linked.imports,
    theme: { ...widgetTheme(dark), radius: '0.4rem' }, state: {}, user: null, appOrigin: ''
  }
  // Top-level document, so the bridge's parent === window: the harness plays host by
  // posting to itself.
  const harness = `<script>
var errors = [], done = false;
addEventListener('message', function (e) {
  var m = e.data; if (!m || m.__nexow !== true) return;
  if (m.type === 'ready') postMessage(${JSON.stringify(init)}, '*');
  // Play an empty, offline host: an empty store, and every other request refused (a
  // request left unanswered would hang a render() that awaits it).
  if (/:request$/.test(m.type) && m.reqId != null) {
    var reply = { __nexow: true, type: m.type.replace(/:request$/, ':response'), reqId: m.reqId };
    if (m.type === 'store:request') reply.result = m.method === 'list' ? [] : null;
    else reply.error = 'offline (design eval)';
    postMessage(reply, '*');
  }
  if ((m.type === 'log' && m.level === 'error') || m.type === 'error') errors.push(String(m.message).slice(0, 300));
  if (m.type === 'boot:done') setTimeout(function () { postMessage({ __nexow: true, type: 'perf:request', reqId: 1, audit: true }, '*'); }, 1500);
  if (m.type === 'perf:result' && !done) { done = true; var s = m.sample;
    document.body.setAttribute('data-audit', JSON.stringify({ booted: true, errors: errors, lowContrast: s.lowContrast || 0, offThemeBg: !!s.offThemeBg, rendered: !!s.rendered })); }
});
</script>`
  const doc = SANDBOX_SRCDOC.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '').replace('<body>', '<body>' + harness)
  const dir = mkdtempSync(join(tmpdir(), 'nexow-design-boot-'))
  const file = join(dir, 'frame.html')
  writeFileSync(file, doc)
  const dom = execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=360,480',
    '--virtual-time-budget=6000', '--dump-dom', `file://${file}`
  ], { encoding: 'utf8', timeout: 60_000 })
  if (shot) {
    execFileSync(CHROME, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--window-size=360,480',
      '--virtual-time-budget=6000', `--screenshot=${shot}`, `file://${file}`
    ], { timeout: 60_000, stdio: 'ignore' })
  }
  const raw = /data-audit="([^"]*)"/.exec(dom)?.[1]
  if (!raw) return { booted: false, errors: ['no audit (boot hung or crashed)'], lowContrast: 0, offThemeBg: false, rendered: false }
  return JSON.parse(raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&')) as Audit
}

async function treeFor(label: string, request: string): Promise<WidgetFile[]> {
  const saved = join(OUT, `${label}.json`)
  if (existsSync(saved)) return JSON.parse(readFileSync(saved, 'utf8')) as WidgetFile[]
  const result = await build(request, { code: '' })
  writeFileSync(saved, JSON.stringify(result.files))
  return result.files
}

describe.runIf(CAN_RUN)('live: generated widgets come out on-theme', () => {
  it('builds everyday widgets that read well in light and dark', { timeout: 900_000 }, async () => {
    mkdirSync(OUT, { recursive: true })
    const entries = Object.entries(DESIGN_REQUESTS)
    const trees = await Promise.all(entries.map(([label, request]) => treeFor(label, request)))
    const report = entries.map(([label], i) => {
      const files = trees[i]!
      const code = scannableCode({ files })
      const shots = process.env.NEXOW_DESIGN_SHOTS === '1'
      const light = audit(files, false, shots ? join(OUT, `${label}-light.png`) : undefined)
      const dark = audit(files, true, shots ? join(OUT, `${label}-dark.png`) : undefined)
      return {
        label,
        unthemedLint: detectUnthemedStyling(code),
        varUses: (code.match(/var\(--nexow-/g) ?? []).length,
        nxUses: (code.match(/\bnx-[a-z]+/g) ?? []).length,
        lowContrastLight: light.lowContrast,
        lowContrastDark: dark.lowContrast,
        offThemeBg: light.offThemeBg || dark.offThemeBg,
        errors: [...light.errors, ...dark.errors].length,
        firstError: light.errors[0] ?? dark.errors[0] ?? '',
        rendered: light.rendered && dark.rendered
      }
    })
    writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2))
    console.table(report)
    for (const r of report) {
      expect.soft(r.rendered, `${r.label} renders`).toBe(true)
      expect.soft(r.errors, `${r.label} boot errors`).toBe(0)
      expect.soft(r.offThemeBg, `${r.label} full-bleed off-theme background`).toBe(false)
      expect.soft(r.unthemedLint, `${r.label} hard-coded colours`).toBe(false)
      expect.soft(r.lowContrastLight + r.lowContrastDark, `${r.label} low-contrast text`).toBeLessThanOrEqual(2)
    }
  })
})
