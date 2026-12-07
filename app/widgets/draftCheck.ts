// "Does what I just wrote actually run?" — asked by the builder before it says it is done.
//
// The lint reads the code; nothing RAN it until the user did, so an undefined variable or an
// unreadable table reached them as a finished build, and fixing it took another turn. Here the
// draft is mounted once, hidden, in the tab that is watching the build (WidgetsThumbnailStage),
// as a SPECTATOR: no orders, AI, wallet, storage or private connections, only public market
// reads — a check must not be able to do anything (see ~/widgets/bridge/spectatorGate).
//
// Every finding buys the model a repair round, so only what cannot be an artefact of that
// restricted mount is one: programming errors, and what the frame measured on its own pixels.

import type { WidgetLogEntry } from '~/widgets/db'
import type { WidgetFile } from '~/widgets/files'
import { SPECTATOR_REFUSAL } from '~/widgets/bridge/spectatorGate'
import type { WidgetPerfProbe } from '~/widgets/stats/types'

/** The size the draft is measured at: an ordinary box on the canvas. */
export const DRAFT_CHECK_SIZE = { width: 480, height: 400 }
/** A server-side loop waits this long for the tab, then finishes without the check. */
export const DRAFT_CHECK_TIMEOUT_MS = 12_000

const PROGRAMMING_ERROR = /\b(?:ReferenceError|TypeError|SyntaxError|RangeError)\b|is not defined|is not a function|is not iterable|Cannot (?:read|set) propert|Cannot access '|before initialization|does not provide an export|no render\(\) export|Unexpected |already been declared|Runaway requestAnimationFrame/
/** An uncaught error, as opposed to one the widget caught and logged with console.error. The
 *  frame reports a crash of render() or of the module as the bare engine message ("x is not
 *  defined"), with no prefix; a logged Error starts with its class name instead. */
const UNCAUGHT = /^Uncaught|^Unhandled rejection|Runaway requestAnimationFrame|no render\(\) export|^(?:[\w$.]+|\(.{1,80}\)) is not (?:defined|a function|a constructor|iterable)|^Cannot (?:read|set|access)|^The requested module|^Unexpected |^Identifier '/

/** One or two small captions are a choice; this many unreadable elements are a defect. */
const MIN_TEXT_FINDINGS = 3

type DraftProbe = Pick<WidgetPerfProbe, 'rendered' | 'horizontalOverflow' | 'lowContrast' | 'offThemeBg' | 'tinyText'>

/** What the hidden run proved wrong, as instructions the builder can act on. */
export function draftFindings(logs: readonly WidgetLogEntry[], probe: DraftProbe | null): string[] {
  const errors = new Set<string>()
  let refused = false
  for (const l of logs) {
    const message = String(l.message ?? '').replace(/\s+/g, ' ').trim()
    if (message.includes(SPECTATOR_REFUSAL)) { refused = true; continue }
    if (l.level === 'error' && UNCAUGHT.test(message) && PROGRAMMING_ERROR.test(message)) errors.add(message.slice(0, 300))
  }
  const out = [...errors].slice(0, 4).map((e) => `Running this version in the browser failed: ${e}`)
  // Pixels of a widget that crashed, or that had its data refused, say nothing about its design.
  if (out.length || !probe) return out
  if (probe.rendered === false && !refused) out.push('Running this version in the browser showed nothing at all: render() must paint something at once (a loading, empty or error state).')
  const size = `${DRAFT_CHECK_SIZE.width}px wide`
  if ((probe.tinyText ?? 0) >= MIN_TEXT_FINDINGS) out.push(`Measured in the browser: ${probe.tinyText} text elements are under 11px and hard to read. Use 13-14px for content and never less than 12px; drop or collapse detail instead of shrinking it.`)
  if ((probe.lowContrast ?? 0) >= MIN_TEXT_FINDINGS) out.push(`Measured in the browser: ${probe.lowContrast} text elements are below 3:1 contrast. Colour text with var(--nexow-text) / var(--nexow-muted).`)
  if (probe.horizontalOverflow) out.push(`Measured in the browser: the content is wider than a ${size} box and is cut off. Let the layout wrap, and put a wide table in its own overflow-x:auto container.`)
  if (probe.offThemeBg) out.push('Measured in the browser: the widget paints a full-bleed background against the theme. Leave the page background transparent.')
  return out
}

// ── The tab's side ───────────────────────────────────────────────────────────

export type DraftChecker = (files: readonly WidgetFile[]) => Promise<string[]>

const checkers = new Map<string, DraftChecker>()
/** The tree each running build last wrote, as this tab saw it. */
const drafts = new Map<string, WidgetFile[]>()

export function registerDraftChecker(widgetId: string, check: DraftChecker): () => void {
  checkers.set(widgetId, check)
  return () => { if (checkers.get(widgetId) === check) checkers.delete(widgetId) }
}

export function noteDraft(widgetId: string, files: WidgetFile[] | null): void {
  if (files?.length) drafts.set(widgetId, files)
  else drafts.delete(widgetId)
}

/** Through globalThis: the server reads this file too (decodeFindings), and has no DOM types. */
const tabHidden = (): boolean =>
  ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState ?? 'visible') !== 'visible'

/** Run the draft here. Empty — "nothing found" — whenever it cannot be run properly: no
 *  builder open, or a hidden tab, whose frames do not paint. Never throws. */
export async function checkDraft(widgetId: string, files = drafts.get(widgetId)): Promise<string[]> {
  const check = checkers.get(widgetId)
  if (!check || !files?.length || tabHidden()) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      check(files),
      new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), DRAFT_CHECK_TIMEOUT_MS) })
    ])
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** The wire form of a verdict, and back. Anything else (a timeout, an old tab) is "no findings". */
export const encodeFindings = (findings: string[]): string => JSON.stringify({ findings })
export function decodeFindings(result: string): string[] {
  try {
    const raw = (JSON.parse(result) as { findings?: unknown }).findings
    return Array.isArray(raw) ? raw.filter((f): f is string => typeof f === 'string' && !!f.trim()).slice(0, 6).map((f) => f.slice(0, 500)) : []
  } catch {
    return []
  }
}
