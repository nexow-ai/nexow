// The Copilot's `screen_recording` tool: record the app (and the conversation) on request —
// "record this walkthrough", "stop recording" — through the same recorder the toolbar uses.
//
// What it cannot do, and is built around: the browser only lets a screen capture start
// right after a real click, never from a program (and never from a spoken "yes"). So
// `start` raises a CLICK-ONLY confirmation — the user's click on its button is the gesture —
// and starts the take straight after it. By voice, Kwami says to press Confirm on the card. Stopping,
// pausing and asking for status need no click. A finished take is left in the review panel;
// saving or publishing it is the user's call (publishing sends it to other people).
//
// Same shape as the other tool modules: static definition, executor over injected deps.

import type { ToolDef, ToolResult } from './copilotAgentLoop'
import type { AppConfirmRequest } from './copilotAppTools'
import type { RecorderControl, RecorderScopeChoice } from '~/capture/recorderControl'
import { formatBytes, formatElapsed } from '~/capture/recorderLimits'

export const RECORDING_OPS = ['start', 'stop', 'pause', 'resume', 'status'] as const
export type RecordingOp = (typeof RECORDING_OPS)[number]

export interface RecordingHost {
  /** The recorder, or null when it is not mounted (no screen capture on this device). */
  control: () => RecorderControl | null
  confirm: (req: AppConfirmRequest) => Promise<boolean | { text: string, recipient: string }>
  /** Injectable so tests need no real time. */
  wait?: (ms: number) => Promise<void>
}

const STOP_WAIT_MS = 60_000
const POLL_MS = 250

export function recordingToolDef(): ToolDef {
  return {
    name: 'screen_recording',
    description: 'Record the screen with the app\'s own recorder. Ops: start {scope?, mic?, tabAudio?, camera?} asks the user to press Confirm on a "Start recording" card — a browser rule: a screen capture can only begin from a real click, never from you or a spoken yes — then their browser asks which screen to share; stop ends the take and leaves it in the review panel (the user saves or publishes it themselves); pause / resume; status says whether it is recording and for how long. scope: "tab" (default: the whole app with its panels and the Copilot — use this to record a conversation or a tour), "canvas" (just the screen the user is on), or "screen" (a whole monitor or another app). mic (default on) records the user\'s voice; tabAudio (default on) records the app\'s own sound, which is Kwami\'s voice — the user must keep "Also share tab audio" ticked in the browser\'s picker; camera (default off) adds the draggable camera bubble. After start, tell the user to press Confirm on the card and pick THIS tab. Only start one take at a time.',
    input_schema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: [...RECORDING_OPS] },
        scope: { type: 'string', enum: ['canvas', 'tab', 'screen'] },
        mic: { type: 'boolean' },
        tabAudio: { type: 'boolean' },
        camera: { type: 'boolean' }
      },
      required: ['op']
    }
  }
}

const SCOPE_WORDS: Record<RecorderScopeChoice, string> = { canvas: 'this screen', tab: 'the whole app', screen: 'your whole screen' }

function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

function describe(c: RecorderControl): string {
  const s = c.state()
  if (s === 'idle') return 'Not recording.'
  if (s === 'starting') return 'Waiting for the user to pick what to share.'
  if (s === 'finalizing') return 'Finishing the file…'
  if (s === 'reviewing') {
    const t = c.take()
    return t ? `A finished take (${formatElapsed(t.durationMs)}, ${formatBytes(t.bytes)}) is waiting in the review panel for the user to save or publish.` : 'A finished take is waiting in the review panel.'
  }
  return `${s === 'paused' ? 'Paused' : 'Recording'} — ${formatElapsed(c.elapsedMs())}, ${formatBytes(c.bytes())} so far.`
}

export function makeRecordingExecutor(host: RecordingHost) {
  const wait = host.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  async function untilState(c: RecorderControl, done: (s: ReturnType<RecorderControl['state']>) => boolean, ms: number): Promise<boolean> {
    for (let left = Math.ceil(ms / POLL_MS); ; left--) {
      if (done(c.state())) return true
      if (left <= 0) return false
      await wait(POLL_MS)
    }
  }

  return async function executeRecording(input: Record<string, unknown>): Promise<ToolResult> {
    const op = input.op as RecordingOp
    if (!(RECORDING_OPS as readonly string[]).includes(op)) throw new Error(`screen_recording needs op: ${RECORDING_OPS.join(', ')}.`)
    const c = host.control()
    if (!c) throw new Error('Screen recording is not available here (it needs a desktop browser that can share the screen).')

    switch (op) {
      case 'status':
        return { content: describe(c), meta: { state: c.state() } }

      case 'start': {
        if (!c.supported()) throw new Error('This browser cannot record the screen.')
        const s = c.state()
        if (s !== 'idle') return { content: `Not started — ${describe(c)}` }

        const scope = (['canvas', 'tab', 'screen'] as const).find((x) => x === input.scope) ?? 'tab'
        const prefs = { scope, mic: bool(input.mic) ?? true, tabAudio: bool(input.tabAudio) ?? true, camera: bool(input.camera) ?? false }
        const heard = [prefs.mic ? 'your microphone' : '', prefs.tabAudio ? 'the app\'s sound (Kwami\'s voice)' : ''].filter(Boolean)
        // The click on THIS confirmation is the user gesture the browser needs. clickOnly keeps
        // a spoken "yes" from answering it — a spoken yes cannot start a capture.
        const answer = await host.confirm({
          action: 'recordStart',
          args: { scope: SCOPE_WORDS[scope], audio: heard.length ? heard.join(' and ') : 'no audio' },
          clickOnly: true
        })
        if (answer !== true) return { content: 'Not started — the user did not confirm.', meta: { declined: true } }

        const restore = c.configure(prefs)
        try {
          await c.start()
        } finally {
          restore()
        }
        const now = c.state()
        if (now !== 'recording') {
          return { content: 'Recording did not start: the screen picker was closed, or the browser refused (it must be opened by a direct click). Ask the user to try again, or to press Record in the toolbar\'s capture menu.', isError: true }
        }
        const tabHint = prefs.tabAudio ? ' If Kwami\'s voice should be in the recording, "Also share tab audio" must be ticked in the picker.' : ''
        return { content: `Recording ${SCOPE_WORDS[scope]}${heard.length ? ` with ${heard.join(' and ')}` : ''}.${tabHint} Say stop (or call stop) to finish.`, meta: { state: now, scope } }
      }

      case 'pause':
      case 'resume': {
        const want = op === 'pause' ? 'recording' : 'paused'
        if (c.state() !== want) return { content: `Nothing to ${op} — ${describe(c)}` }
        if (op === 'pause') c.pause()
        else c.resume()
        return { content: op === 'pause' ? 'Paused.' : 'Resumed.', meta: { state: c.state() } }
      }

      case 'stop': {
        const s = c.state()
        if (s === 'starting') return { content: 'The user has not picked a screen to share yet, so nothing is recording. Ask them to pick one or cancel.' }
        if (s !== 'recording' && s !== 'paused') return { content: `Nothing to stop — ${describe(c)}` }
        await c.stop()
        const ok = await untilState(c, (st) => st === 'reviewing' || st === 'idle', STOP_WAIT_MS)
        if (!ok) return { content: 'Stopping — the file is still being finished; it will appear in the review panel.' }
        const t = c.take()
        return {
          content: t
            ? `Stopped. The take (${formatElapsed(t.durationMs)}, ${formatBytes(t.bytes)}) is open in the review panel — the user can save it or publish it from there; I do not publish it.`
            : 'Stopped.',
          meta: { durationMs: t?.durationMs, bytes: t?.bytes }
        }
      }
    }
    throw new Error(`screen_recording needs op: ${RECORDING_OPS.join(', ')}.`)
  }
}
