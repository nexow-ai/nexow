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
import { withoutComments } from '~/widgets/stripComments'

/** The prompt section, spliced into WIDGET_CONTRACT_PROMPT. Plain text: it is embedded in a
 *  template literal there, so it must contain no backticks or `${`. */
export const PERFORMANCE_CONTRACT_PROMPT = `PERFORMANCE CONTRACT (the widget must feel instant — MANDATORY)
Dashboards run many widgets at once, each in its own sandbox, so a widget that is slow to appear or that does work nobody can see slows the WHOLE app. Follow these rules:
- PAINT FIRST, THEN LOAD. The very first statement of render() writes a visible skeleton/last-known state into ctx.mount — BEFORE any \`await\` (including \`await import(...)\` of a CDN library). The user must see the widget's shape within one frame; everything slow happens after that and swaps in.
- STALE-WHILE-REVALIDATE. When the widget shows fetched data, keep the last good payload in ctx.setState (a small, JSON-safe slice — the last few hundred rows at most, never a whole dataset) and paint it immediately on the next load from ctx.state, then refetch and replace it. A reload should show the previous numbers at once, not a spinner.
- LAZY-LOAD HEAVY LIBRARIES. Import charts, maps, 3D and big parsers with \`await import('https://esm.sh/pkg@x')\` AFTER the skeleton is painted, and only on the code path that needs them (a tab or a toggle the user has not opened yet should not pay for its library). Start independent imports and data calls together with Promise.all — never one after another when neither needs the other.
- DEFER WHAT THE FIRST FRAME DOES NOT NEED. Secondary panels, tooltips' data, history behind a "more" button, and anything below the fold load on demand, after first paint, or when the widget scrolls into view (IntersectionObserver on an element inside ctx.mount). Use requestIdleCallback (with a setTimeout fallback) for non-urgent setup.
- DO NOT WORK WHILE UNSEEN. No polling, WebSocket subscriptions or animation for a hidden widget: prefer ctx.data.subscribe (the host pauses it off-screen), stop your own polling timers in ctx.onPause (and skip periodic work while ctx.paused) and restart them, refetching the gap, in ctx.onResume; pause animation when document.hidden. Never use setInterval below 250 ms; poll at the data's real cadence (seconds to minutes) and never faster than the source updates.
- BATCH DOM WORK. Update the DOM at most once per animation frame (collect changes, flush in one requestAnimationFrame), build lists with DocumentFragment or one innerHTML assignment, never touch layout in a loop (read all sizes, then write), and cap the DOM: virtualize or paginate anything that could exceed ~200 nodes.
- KEEP PAYLOADS SMALL. Ask the source for only the rows and fields shown (limit, interval, fields), downsample long series before drawing, give images loading="lazy" and decoding="async", and cache with ctx.data.http({ cacheSeconds }) whenever the data does not change second to second.
- KEEP STORAGE WRITES COLD. ctx.store holds items the USER creates one at a time (todos, notes, saved entries). It is NOT a time series, log, metrics buffer or cache: never write one key per sample/tick/price/frame, and never prune old keys in a loop — every delete leaves a permanent tombstone row that every one of the user's devices downloads at every cold start (one real account carried 60,000 of them and took 25 seconds to boot). Keep a series in ONE key as a bounded array (for example ctx.store.put('series', last500)), written at most once every few seconds and only when it changed, or in ctx.setState; downsample before storing.`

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

/** The index of the bracket that closes the one at `open` ( `(`, `[` or `{` ), skipping
 *  strings, template literals and comments; -1 when it never closes. A lexical scan, not a
 *  parser — enough to say "is this text inside that call's argument list". */
function closerOf(code: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const stack: string[] = []
  for (let i = open; i < code.length; i++) {
    const c = code[i]!
    const next = code[i + 1]
    if (c === '/' && next === '/') {
      const nl = code.indexOf('\n', i)
      if (nl < 0) return -1
      i = nl
    } else if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2)
      if (end < 0) return -1
      i = end + 1
    } else if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < code.length && code[i] !== c; i++) if (code[i] === '\\') i++
    } else if (pairs[c]) {
      stack.push(pairs[c]!)
    } else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) return -1
      if (!stack.length) return i
    }
  }
  return -1
}

/** The text between a call's parentheses (`name(` found at `from`), or ''. */
function callArgs(code: string, from: number, headLen: number): string {
  const open = from + headLen - 1
  const close = closerOf(code, open)
  return close > open ? code.slice(open + 1, close) : ''
}

const STORE_PUT = /\bctx\.store\.put\s*\(/g
const STORE_DELETE = /\bctx\.store\.delete\s*\(/
/** A first argument that is not a plain string literal — a key computed per call. */
const COMPUTED_KEY = /\bctx\.store\.put\s*\(\s*(?!(?:'[^'\\]*'|"[^"\\]*")\s*[,)])/

/**
 * `ctx.store` used as a time series: a key per tick from a timer or subscription, or old
 * keys pruned in a loop. Both leave a permanent tombstone row per delete (see the prompt's
 * KEEP STORAGE WRITES COLD) — the pattern behind a 25-second cold boot on a real account.
 */
function storeTimeSeriesIssue(code: string): string | null {
  // (a) a per-call key written from something that fires over and over
  for (const m of code.matchAll(/\b(?:setInterval|requestAnimationFrame)\s*\(|\bctx\.data\.subscribe\s*\(/g)) {
    const args = callArgs(code, m.index!, m[0].length)
    if (args && COMPUTED_KEY.test(args) && args.includes('ctx.store.put')) {
      return 'The code writes to ctx.store with a computed key from inside a timer or live subscription — a key per sample.'
    }
  }
  // (b) pruning by count/age: a loop that deletes keys while trimming a list
  for (const m of code.matchAll(/\b(?:for|while)\s*\(|\.(?:forEach|map)\s*\(/g)) {
    const head = m.index! + m[0].length - 1
    const headEnd = closerOf(code, head)
    if (headEnd < 0) continue
    let span: string
    if (m[0].startsWith('.')) {
      // `list.slice(MAX).forEach(k => ctx.store.delete(k))` — the trimming is in the receiver, so
      // the span starts at the beginning of that statement.
      const stmt = Math.max(code.lastIndexOf(';', m.index!), code.lastIndexOf('\n', m.index!), code.lastIndexOf('{', m.index!)) + 1
      span = code.slice(stmt, headEnd + 1)
    } else {
      span = code.slice(m.index!, headEnd + 1)
      const after = code.slice(headEnd + 1).match(/^\s*(\{)?/)
      if (after?.[1]) {
        const bodyEnd = closerOf(code, headEnd + 1 + (after[0].length - 1))
        if (bodyEnd > 0) span = code.slice(m.index!, bodyEnd + 1)
      } else {
        const semi = code.indexOf(';', headEnd)
        span = code.slice(m.index!, semi > 0 ? semi : headEnd + 80)
      }
    }
    if (STORE_DELETE.test(span) && /\.(?:shift|pop|splice|slice)\s*\(|\b(?:length|size)\b\s*[>-]|\b(?:MAX|LIMIT|KEEP|CAP)\w*/i.test(span)) {
      return 'The code deletes ctx.store keys in a loop that trims a list to a size — pruning old samples.'
    }
  }
  return null
}

export function lintWidgetPerformance(code: string, files?: readonly WidgetFile[]): string[] {
  const issues: string[] = []
  const entry = files?.length ? (files.find((f) => f.path === ENTRY_PATH)?.code ?? code) : code
  // Comments are blanked first: commented-out code and prose about timers are not the widget.
  const scanned = withoutComments(files?.length ? scannableCode({ files: [...files] }) : code)

  // Blank until the first await resolves. The worst offender is `await import(cdn)` first in
  // render(): the widget is an empty box for as long as the library takes to arrive.
  const body = renderBody(entry)
  if (body) {
    const aw = firstAwait(body)
    const mount = firstMountUse(body)
    // `await boot(ctx)` — the awaited call itself receives the mount, so it may well paint before
    // its own first await (a shared helper does). Only a mount that first appears AFTER the
    // statement that awaits is evidence of a blank box.
    const sameStatement = aw >= 0 && mount >= 0 && !/[;\n]/.test(body.slice(aw, mount))
    if (aw >= 0 && mount >= 0 && aw < mount && !sameStatement) {
      issues.push(
        'render() awaits something (a ctx.data call or an `await import(...)`) BEFORE it touches ctx.mount, so the widget is a blank '
        + 'box until that resolves. Paint a skeleton or the last-known state into ctx.mount as the FIRST statement of render(), then '
        + 'await — see PERFORMANCE CONTRACT: paint first, then load.'
      )
    }
  }

  // ctx.store as a time series: tombstones that every device downloads forever.
  const seriesIssue = storeTimeSeriesIssue(scanned)
  if (seriesIssue) {
    issues.push(
      `${seriesIssue} ctx.store is for items the user authors one at a time; every delete leaves a permanent tombstone row that `
      + 'each of the user\'s devices downloads at every cold start (one real account had 60,000 and booted in 25 seconds). Keep the '
      + 'series in ONE key as a bounded array (e.g. ctx.store.put(\'series\', last500), at most once every few seconds and only when '
      + 'it changed) or in ctx.setState, and downsample before storing — see PERFORMANCE CONTRACT: keep storage writes cold.'
    )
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
