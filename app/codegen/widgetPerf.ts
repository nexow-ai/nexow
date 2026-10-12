// THE WIDGET PERFORMANCE CONTRACT — the lint half.
//
// The prompt section PERFORMANCE_CONTRACT_PROMPT tells the builder how to make a widget feel
// instant; `lintWidgetPerformance` is what the verifier uses to notice when it did not. Like
// the documentation lint, these are deliberately NOT part of lintWidgetCode: a slow widget
// still works, so it must not turn the build red. They buy exactly one thing — the single
// in-turn repair round the verifier already spends, while the build's context is hot.
//
// Heuristics, kept narrow on purpose. A false positive costs a billed repair round, so each
// check only fires on a shape that is unambiguous in practice.
import { ENTRY_PATH, scannableCode, type WidgetFile } from '~/widgets/files'

/** The prompt section, spliced into WIDGET_CONTRACT_PROMPT. Plain text: it is embedded in a
 *  template literal there, so it must contain no backticks or `${`. */
export const PERFORMANCE_CONTRACT_PROMPT = `PERFORMANCE CONTRACT (the widget must feel instant — MANDATORY)
Dashboards run many widgets at once, each in its own sandbox, so a widget that is slow to appear or that does work nobody can see slows the WHOLE app. Follow these rules:
- PAINT FIRST, THEN LOAD. The very first statement of render() writes a visible skeleton/last-known state into ctx.mount — BEFORE any \`await\` (including \`await import(...)\` of a CDN library). The user must see the widget's shape within one frame; everything slow happens after that and swaps in.
- STALE-WHILE-REVALIDATE. When the widget shows fetched data, keep the last good payload in ctx.setState (a small, JSON-safe slice — the last few hundred rows at most, never a whole dataset) and paint it immediately on the next load from ctx.state, then refetch and replace it. A reload should show the previous numbers at once, not a spinner.
- LAZY-LOAD HEAVY LIBRARIES. Import charts, maps, 3D and big parsers with \`await import('https://esm.sh/pkg@x')\` AFTER the skeleton is painted, and only on the code path that needs them (a tab or a toggle the user has not opened yet should not pay for its library). Start independent imports and data calls together with Promise.all — never one after another when neither needs the other.
- DEFER WHAT THE FIRST FRAME DOES NOT NEED. Secondary panels, tooltips' data, history behind a "more" button, and anything below the fold load on demand, after first paint, or when the widget scrolls into view (IntersectionObserver on an element inside ctx.mount). Use requestIdleCallback (with a setTimeout fallback) for non-urgent setup.
- DO NOT WORK WHILE UNSEEN. No polling, WebSocket subscriptions or animation for a hidden widget: prefer ctx.data.subscribe (the host pauses it off-screen), pause your own timers/animation when document.hidden, and refetch in ctx.onResume. Never use setInterval below 250 ms; poll at the data's real cadence (seconds to minutes) and never faster than the source updates.
- BATCH DOM WORK. Update the DOM at most once per animation frame (collect changes, flush in one requestAnimationFrame), build lists with DocumentFragment or one innerHTML assignment, never touch layout in a loop (read all sizes, then write), and cap the DOM: virtualize or paginate anything that could exceed ~200 nodes.
- KEEP PAYLOADS SMALL. Ask the source for only the rows and fields shown (limit, interval, fields), downsample long series before drawing, give images loading="lazy" and decoding="async", and cache with ctx.data.http({ cacheSeconds }) whenever the data does not change second to second.`

/** Position of the first `await` (not inside a comment) in `body`, or -1. */
function firstAwait(body: string): number {
  const stripped = body.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length)).replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
  const m = /\bawait\b/.exec(stripped)
  return m ? m.index : -1
}

/** The text of the entry's render() from its opening brace on, or '' when it cannot be told. */
function renderBody(code: string): string {
  const m = /export\s+(?:async\s+)?function\s+render\s*\([^)]*\)\s*\{|export\s+const\s+render\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{/.exec(code)
  return m ? code.slice(m.index + m[0].length) : ''
}

/** The first thing render() does to ctx.mount: any mention of it. Delegating the mount to a
 *  helper (passing ctx or ctx.mount along) counts — the helper paints. */
function firstMountUse(body: string): number {
  const m = /\bctx\.mount\b|\bctx\b\s*[,)]/.exec(body)
  return m ? m.index : -1
}

export function lintWidgetPerformance(code: string, files?: readonly WidgetFile[]): string[] {
  const issues: string[] = []
  const entry = files?.length ? (files.find((f) => f.path === ENTRY_PATH)?.code ?? code) : code
  const scanned = files?.length ? scannableCode({ files: [...files] }) : code

  // Blank until the first await resolves. The worst offender is `await import(cdn)` first in
  // render(): the widget is an empty box for as long as the library takes to arrive.
  const body = renderBody(entry)
  if (body) {
    const aw = firstAwait(body)
    const mount = firstMountUse(body)
    if (aw >= 0 && mount >= 0 && aw < mount) {
      issues.push(
        'render() awaits something (a ctx.data call or an `await import(...)`) BEFORE it touches ctx.mount, so the widget is a blank '
        + 'box until that resolves. Paint a skeleton or the last-known state into ctx.mount as the FIRST statement of render(), then '
        + 'await — see PERFORMANCE CONTRACT: paint first, then load.'
      )
    }
  }

  // A sub-250ms timer keeps the main thread (and the whole dashboard) busy forever.
  for (const m of scanned.matchAll(/\bsetInterval\s*\([^;]*?,\s*(\d+)\s*\)/g)) {
    const ms = Number(m[1])
    if (ms > 0 && ms < 250) {
      issues.push(
        `The code runs setInterval at ${ms} ms. A timer that fast is a permanent main-thread cost multiplied by every widget on the `
        + 'screen. Poll at the data\'s real cadence (>= 1 s), use ctx.data.subscribe for live data, and drive animation with '
        + 'requestAnimationFrame (cancelled in ctx.onCleanup) instead.'
      )
      break
    }
  }
  return issues
}
