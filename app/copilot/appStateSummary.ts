// The Copilot's view of "where am I" — a compact, model-facing readout of the app.
//
// It rides on each USER turn as an <app_state> block (stored on the message, replayed
// verbatim), NOT in the system prompt. The system prompt is the cached prefix: when the
// active screen's widget list lived there, every spoken "go to the next screen" changed
// it and re-wrote the whole cached prompt (tools + system) on the next turn. On the user
// turn it changes only what is new, and replaying it byte-identically keeps the rolling
// history cache valid.
//
// Plain module: no Vue. The browser builds the snapshot (useCopilotAppDeps); tests feed
// it literals.

import { activeWorkspace, type AppTree } from './appActions'


/** Board elements named in the per-turn state; a bigger board is paged with op "list". */
const BOARD_STATE_MAX = 60
export interface AppStateSnapshot {
  tree: AppTree
  /** Open panels (surface ids) and the tab each shows. */
  panels: Array<{ surface: string, tab?: string, expanded?: boolean }>
  unread?: { notifications?: number, messages?: number, notices?: number }
  mode?: string
  theme?: string
  locale?: string
  /** What Kwami's fast path did since the last Copilot turn ("opened settings"). */
  voiceActions?: string[]
  /** What the Copilot's PREVIOUS turn did through its tools ("open_surface — Opened
   *  settings (themes)"). The history replays only answer text, not tool calls, so
   *  without this the model reads its own earlier "I opened Settings" as a claim it
   *  never backed with a tool — and spends the next answer "correcting" it. */
  previousActions?: string[]
  /** Whiteboard elements on the ACTIVE screen (notes, shapes…), so "that note" resolves. */
  board?: Array<{ id: string, kind: string, text?: string, at: string }>
  /** The screen recorder, only while it is doing something (not idle). */
  recording?: { state: string, elapsedMs: number }
}

/** Hard cap for the block — it is paid on every turn of the conversation. */
export const APP_STATE_MAX_CHARS = 1200

/** One line: where the user is and what's open. Returned after every view change. */
export function formatWhere(s: AppStateSnapshot): string {
  const ws = activeWorkspace(s.tree)
  const idx = ws ? ws.screens.findIndex((x) => x.id === s.tree.activeScreenId) : -1
  const screen = idx >= 0 ? ws!.screens[idx] : undefined
  const place = ws && screen ? `${ws.name} › ${screen.name} (screen ${idx + 1} of ${ws.screens.length})` : 'no screen'
  const open = s.panels.length
    ? s.panels.map((p) => `${p.surface}${p.tab ? ` (${p.tab})` : ''}${p.expanded ? ' maximized' : ''}`).join(', ')
    : 'nothing'
  return `Now on ${place}; open: ${open}.`
}

/** The full readout, capped at APP_STATE_MAX_CHARS. Widget ids are included because
 *  read_widget / refine_widget / link_widgets take ids. */
export function formatAppState(s: AppStateSnapshot, max = APP_STATE_MAX_CHARS): string {
  const lines: string[] = [formatWhere(s)]

  const ws = activeWorkspace(s.tree)
  const screen = ws?.screens.find((x) => x.id === s.tree.activeScreenId)
  const widgets = screen?.widgets ?? []
  lines.push(
    widgets.length
      ? `Widgets on this screen: ${widgets.map((w) => {
          const state = [w.hidden ? 'hidden' : '', w.tiled ? 'tile' : '', w.collapsed ? 'title-only' : ''].filter(Boolean).join(', ')
          return `${w.title} [${w.id}${w.at ? ` ${w.at}` : ''}]${state ? ` (${state})` : ''}`
        }).join(', ')}`
      : 'Widgets on this screen: none'
  )

  if (s.board?.length) {
    const shown = s.board.slice(0, BOARD_STATE_MAX).map((e) => `${e.kind}${e.text ? ` "${e.text.replace(/\s+/g, ' ').slice(0, 18)}"` : ''} [${e.id} ${e.at}]`)
    lines.push(`Board elements: ${shown.join(', ')}${s.board.length > BOARD_STATE_MAX ? ` … +${s.board.length - BOARD_STATE_MAX} more (canvas_elements op "list")` : ''}`)
  }

  const tree = s.tree.workspaces
    .map((w) => `${w.name}: ${w.screens.map((x) => (x.id === s.tree.activeScreenId ? `${x.name}*` : x.name)).join(', ') || '(empty)'}`)
    .join(' · ')
  lines.push(`Workspaces → screens: ${tree}`)
  if (screen?.boardElements?.length) {
    // Keep user-authored text/URLs out of this trusted navigation readout. The
    // insertion result returns the exact element; look can inspect its content.
    const els = screen.boardElements
    const r2 = (n: number) => Math.round(n * 100) / 100
    lines.push(`Canvas elements: ${els.slice(0, BOARD_STATE_MAX).map(el => `${el.kind} [${el.id}] at ${r2(el.fx)},${r2(el.fy)} size ${r2(el.fw)},${r2(el.fh)}${el.above ? ' above widgets' : ''}`).join('; ')}${els.length > BOARD_STATE_MAX ? ` … +${els.length - BOARD_STATE_MAX} more (canvas_elements op "list")` : ''}`)
  }
  if (screen) lines.push(`Canvas: ${screen.locked ? 'locked' : 'unlocked'}, zoom ${Math.round((screen.zoom ?? 1) * 100)}%, scrolling horizontal ${screen.allowXScroll !== false ? 'on' : 'off'}, vertical ${screen.allowYScroll !== false ? 'on' : 'off'}.`)
  if(s.tree.panels?.length)lines.push(`Custom panel widgets: ${s.tree.panels.map(panel=>`${panel.title} [panel:${panel.id}] (${panel.open ? 'open' : 'closed'}; widget ${panel.widgetId})`).join(', ')}`)

  const u = s.unread ?? {}
  const unread = [
    u.notifications ? `${u.notifications} notification(s)` : '',
    u.messages ? `${u.messages} message(s)` : '',
    u.notices ? `${u.notices} alert(s)` : ''
  ].filter(Boolean)
  if (unread.length) lines.push(`Unread: ${unread.join(', ')}`)

  const look = [s.mode ? `mode ${s.mode}` : '', s.theme ? `theme ${s.theme}` : '', s.locale ? `language ${s.locale}` : ''].filter(Boolean)
  if (look.length) lines.push(`Appearance: ${look.join(', ')}`)

  if (s.recording) {
    const sec = Math.floor(s.recording.elapsedMs / 1000)
    lines.push(`Screen recording: ${s.recording.state}${s.recording.state === 'recording' || s.recording.state === 'paused' ? ` ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : ''}`)
  }

  if (s.previousActions?.length) lines.push(`Your previous turn's tools did: ${s.previousActions.slice(0, 8).join('; ')}`)
  if (s.voiceActions?.length) lines.push(`Since your last turn, by voice: ${s.voiceActions.slice(-6).join('; ')}`)

  return capLines(lines, max)
}

/** Join lines, trimming the longest ones (widget list, tree) to fit — never cutting the
 *  first line, which is where the user is. */
function capLines(lines: string[], max: number): string {
  let out = lines.join('\n')
  if (out.length <= max) return out
  const trimmed = [...lines]
  // Shrink the two long lines first (widgets = 1, tree = 2), then anything else.
  for (const i of [3, 2, 1, ...trimmed.keys()]) {
    if (i === 0 || !trimmed[i]) continue
    const over = trimmed.join('\n').length - max
    if (over <= 0) break
    const line = trimmed[i]!
    const keep = Math.max(40, line.length - over - 2)
    if (keep < line.length) trimmed[i] = `${line.slice(0, keep)}…`
  }
  out = trimmed.join('\n')
  return out.length <= max ? out : `${out.slice(0, max - 1)}…`
}

/** The block a user turn carries. */
export function appStateBlock(context: string): string {
  return `<app_state>\n${context}\n</app_state>`
}
