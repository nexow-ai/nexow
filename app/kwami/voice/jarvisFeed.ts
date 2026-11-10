// What the Jarvis HUD shows about the Copilot's work — pure.
//
// kwami 2.3's Jarvis renderer has a voice of its own besides audio: `signal(kind, label)`
// flashes an event, `log(text)` scrolls a line, `setStatus(key, {label, value, hot})`
// pins a readout. This turns the Copilot's turn timeline into those calls by diffing
// what was already reported, so a re-render (or a mirrored checkpoint repainting the
// whole turn) never replays an old event.

import type { CopilotEvent } from '~/copilot/copilotTypes'

export type JarvisSignalKind = 'info' | 'message' | 'tool' | 'success' | 'warning' | 'error'

export type JarvisCommand =
  | { kind: 'signal', signal: JarvisSignalKind, label?: string }
  | { kind: 'log', text: string }
  | { kind: 'status', key: string, value: { label: string, value: string, hot?: boolean } | null }

/** step id → last status reported for it. */
export type JarvisSeen = ReadonlyMap<string, string>

const LOG_MAX = 48

function short(text: string, max = LOG_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** New HUD commands for `events`, given what was already shown. */
export function jarvisCommandsFor(events: readonly CopilotEvent[], seen: JarvisSeen): { commands: JarvisCommand[], seen: Map<string, string> } {
  const next = new Map(seen)
  const commands: JarvisCommand[] = []
  for (const e of events) {
    if (e.type !== 'tool') continue
    const before = next.get(e.id)
    if (before === e.status) continue
    next.set(e.id, e.status)
    const label = short(e.title || e.name)
    if (e.status === 'running' && before === undefined) {
      commands.push({ kind: 'signal', signal: 'tool', label }, { kind: 'log', text: `› ${label}` })
    } else if (e.status === 'done') {
      commands.push({ kind: 'signal', signal: 'success', label }, { kind: 'log', text: `✓ ${label}` })
    } else if (e.status === 'error') {
      commands.push({ kind: 'signal', signal: 'error', label }, { kind: 'log', text: `✕ ${label}` })
    }
  }
  return { commands, seen: next }
}

/** A heard utterance as a HUD log line. */
export function jarvisHeard(text: string): JarvisCommand {
  return { kind: 'log', text: `> ${short(text)}` }
}
