// The pre-publish check on model-authored widget code.
//
// Its job is narrow and worth stating: catch the failures that reach OTHER
// PEOPLE. A widget that throws on boot, one whose animation loop re-arms twice a
// frame (which took the whole app to "Page Unresponsive" in production), and one
// that renders nothing at all — those are the three that shipped before this
// existed. Everything else is the author's business.

import { describe, it, expect } from 'vitest'
import { smokeVerdict, smokeIssueKey } from '~/widgets/smokeTest'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'
import { backendNotDeployedLog } from '~/widgets/apps/bridgeReplies'
import type { WidgetLogEntry } from '~/widgets/db'

const log = (level: WidgetLogEntry['level'], message: string): WidgetLogEntry => ({
  level,
  message,
  time: 1
})

describe('smokeVerdict', () => {
  it('passes a widget that ran and drew something', () => {
    expect(smokeVerdict([log('log', 'loaded 200 candles')], true)).toEqual({ ok: true, issues: [] })
  })

  it('ignores the backend-not-deployed line: a stage mount never has a deployment', () => {
    const line = backendNotDeployedLog('ctx.db.query', 'orders', true)
    expect(smokeVerdict([log('error', line)], true)).toEqual({ ok: true, issues: [] })
  })

  it('catches a module that threw on boot', () => {
    const verdict = smokeVerdict([log('error', 'Widget error: cannot read properties of undefined')], false)
    expect(verdict.ok).toBe(false)
    expect(verdict.issues[0]!.code).toBe('boot-error')
    expect(verdict.issues[0]!.detail).toContain('Widget error')
  })

  it('catches a missing render export', () => {
    const verdict = smokeVerdict([log('error', 'Widget error: Widget module has no render() export')], false)
    expect(verdict.issues.map((i) => i.code)).toContain('boot-error')
  })

  it('catches the runaway animation loop, whatever level it was logged at', () => {
    const verdict = smokeVerdict(
      [log('warn', 'Runaway requestAnimationFrame loop throttled: this widget scheduled more than 32…')],
      true
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.issues[0]!.code).toBe('runaway-loop')
  })

  it('catches a widget heavy enough to stutter the page', () => {
    // The host cannot attribute a long task to an iframe, so this signal can only
    // come from the sandbox timing its own frames.
    const verdict = smokeVerdict([log('warn', 'Slow animation frames: this widget spent over 50ms per frame…')], true)
    expect(verdict.issues.map((i) => i.code)).toEqual(['slow-frames'])
  })

  it('catches a widget that boots cleanly and renders nothing', () => {
    const verdict = smokeVerdict([], false)
    expect(verdict.issues.map((i) => i.code)).toEqual(['blank-render'])
  })

  it('does not also cry "blank" about a widget that already failed to boot', () => {
    // Saying it twice tells the author nothing the first line didn't.
    const verdict = smokeVerdict([log('error', 'Widget error: boom')], false)
    expect(verdict.issues.map((i) => i.code)).toEqual(['boot-error'])
  })

  it('reports a plain runtime error separately from a boot failure', () => {
    const verdict = smokeVerdict([log('error', 'Failed to fetch candles')], true)
    expect(verdict.issues.map((i) => i.code)).toEqual(['runtime-error'])
  })

  it('reports each kind once, however many times it was logged', () => {
    const verdict = smokeVerdict(
      [log('error', 'boom one'), log('error', 'boom two'), log('error', 'boom three')],
      true
    )
    expect(verdict.issues).toHaveLength(1)
  })

  it('trims a runaway log line so a chatty widget cannot flood the toast', () => {
    const verdict = smokeVerdict([log('error', 'x'.repeat(5000))], true)
    expect(verdict.issues[0]!.detail.length).toBeLessThanOrEqual(201)
  })

  it('survives malformed log entries', () => {
    const junk = [{ level: 'error' }, {}, null] as unknown as WidgetLogEntry[]
    expect(() => smokeVerdict(junk, true)).not.toThrow()
  })
})

describe('detection stays wired to the sandbox', () => {
  it('matches the phrase the sandbox rAF guard actually logs', () => {
    // The guard lives in a template string inside the sandbox document, so a
    // reworded warning would silently stop being detected. Pin them together.
    expect(SANDBOX_SRCDOC).toContain('Runaway requestAnimationFrame')
  })

  it('matches the prefix the sandbox uses to report a boot failure', () => {
    expect(SANDBOX_SRCDOC).toContain("'Widget error: '")
  })

  it('matches the phrase the sandbox frame watchdog logs', () => {
    expect(SANDBOX_SRCDOC).toContain('Slow animation frames')
  })
})

describe('smokeIssueKey', () => {
  it('namespaces under widget.smoke so every code has a translation', () => {
    expect(smokeIssueKey('runaway-loop')).toBe('widget.smoke.runaway-loop')
  })
})
