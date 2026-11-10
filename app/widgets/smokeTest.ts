// Does this widget actually work? — the check that runs before it is shared.
//
// Widget code is model-authored, and nothing used to verify it before it reached
// other people. The cost of that showed up in production: a published widget
// whose animation loop re-armed twice per frame took the WHOLE app to "Page
// Unresponsive" for every reader who scrolled past it, and several shared
// widgets rendered as permanent blank tiles because their empty-data branch drew
// nothing at all. Both are visible within seconds of running the code — nobody
// was looking.
//
// This is the verdict half: pure, so it can be tested without a browser. The
// staging half (mount the code off-screen, collect logs, capture) lives in
// WidgetsThumbnailStage, which already mounts a hidden runtime to grab the
// thumbnail — the smoke test rides that same mount rather than paying for a
// second one.
//
// It NEVER blocks a publish. An author may knowingly share a widget that needs a
// venue the checker doesn't have; the verdict is advice, shown where they can
// act on it, not a gate.

import type { WidgetLogEntry } from '~/widgets/db'
import { isBackendNotDeployedLog } from '~/widgets/apps/bridgeReplies'

export type SmokeIssueCode = 'boot-error' | 'runaway-loop' | 'slow-frames' | 'blank-render' | 'runtime-error'

export interface SmokeIssue {
  code: SmokeIssueCode
  /** The log line that proves it, trimmed for display. Empty for blank-render,
   *  which is proven by the absence of a capture rather than by a message. */
  detail: string
}

export interface SmokeVerdict {
  ok: boolean
  issues: SmokeIssue[]
}

/** The one-time warning the sandbox's rAF guard emits (see ~/widgets/sandbox).
 *  Matched loosely on the distinctive phrase so a reworded message doesn't
 *  silently stop being detected — the test in test/widgets/smokeTest.ts pins the
 *  real string against the sandbox source. */
const RUNAWAY_MARKER = 'Runaway requestAnimationFrame'
/** The sandbox's frame-cost watchdog — a widget that stutters the page for
 *  everyone running it, which only the widget itself can measure. */
const SLOW_FRAME_MARKER = 'Slow animation frames'
/** How the sandbox reports a module that threw on import or in render(). */
const BOOT_MARKERS = [
  'Widget error:',
  'has no render() export',
  'Widget module has no'
]

function trim(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim()
  return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean
}

/**
 * Turn what a staged run produced into a verdict.
 *
 * `captured` is whether the runtime ever became capturable — the cheapest proxy
 * we have for "it drew something". A widget that boots, renders nothing and logs
 * nothing is exactly the blank tile this exists to catch, and it is the only
 * signal that catches it.
 */
export function smokeVerdict(logs: readonly WidgetLogEntry[], captured: boolean): SmokeVerdict {
  const issues: SmokeIssue[] = []
  const seen = new Set<SmokeIssueCode>()
  const add = (code: SmokeIssueCode, detail: string) => {
    if (seen.has(code)) return
    seen.add(code)
    issues.push({ code, detail })
  }

  for (const entry of logs) {
    const message = String(entry?.message ?? '')
    if (message.includes(RUNAWAY_MARKER)) {
      add('runaway-loop', trim(message))
      continue
    }
    if (message.includes(SLOW_FRAME_MARKER)) {
      add('slow-frames', trim(message))
      continue
    }
    if (entry?.level !== 'error') continue
    // A stage mount never has a deployment, so this says nothing about the build.
    if (isBackendNotDeployedLog(message)) continue
    if (BOOT_MARKERS.some((marker) => message.includes(marker))) {
      add('boot-error', trim(message))
      continue
    }
    add('runtime-error', trim(message))
  }

  // Only reported on its own: a widget that threw at boot obviously drew nothing,
  // and saying so twice tells the author nothing the first line didn't.
  if (!captured && !seen.has('boot-error') && !seen.has('runaway-loop') && !seen.has('slow-frames')) {
    add('blank-render', '')
  }

  return { ok: issues.length === 0, issues }
}

/** i18n key for an issue's headline, under `widget.smoke.*`. */
export function smokeIssueKey(code: SmokeIssueCode): string {
  return `widget.smoke.${code}`
}
