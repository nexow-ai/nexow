// The widget builder's slash commands — the "/" palette of the composer. A registry of
// pure descriptions; each command's `run` acts through a context the composer supplies,
// so the registry knows nothing of Vue, the chat composable or the editor tabs' store.
// Labels/descriptions are i18n keys resolved by the palette (`widget.chat.cli.commands.*`).

import type { WidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'

export type WidgetReasoning = 'fast' | 'balanced' | 'deep'
export type ChatMode = 'build' | 'plan'

export interface ChatCommandContext {
  /** The chat composable's verbs the commands need. */
  chat: {
    compact: () => Promise<unknown> | unknown
    reset: () => Promise<unknown> | unknown
    retry: () => Promise<unknown> | unknown
    stop: () => unknown
  }
  prefs: {
    toggle: (key: 'webSearch' | 'turbo') => void
    setReasoning: (level: WidgetReasoning) => void
    toggleReasoning: () => void
  }
  mode: () => ChatMode
  setMode: (mode: ChatMode) => void
  ui: {
    openAttach: () => void
    openConnections: (query?: string) => void
    setTab: (tab: WidgetEditorTab) => void
    /** Append a local, non-persisted note to the transcript (help, cost). */
    note: (kind: 'help' | 'cost' | 'info', text?: string) => void
    confirm: (what: 'clear') => Promise<boolean>
  }
}

export interface ChatCommand {
  name: string
  /** Argument placeholder for the palette (e.g. "venue", "fast|balanced|deep"). */
  args?: string
  /** i18n key under widget.chat.cli.commands. */
  key: string
  run: (ctx: ChatCommandContext, arg: string) => Promise<void> | void
}

const TAB_COMMANDS: [string, WidgetEditorTab][] = [
  ['docs', 'docs'],
  ['code', 'code'],
  ['logs', 'logs'],
  ['wires', 'links'],
  // The old API tab is the Public API section of Backend; /api still finds it.
  ['api', 'backend'],
  ['stats', 'stats'],
  ['backend', 'backend'],
  ['data', 'data']
]

export const CHAT_COMMANDS: readonly ChatCommand[] = [
  { name: 'help', key: 'help', run: (ctx) => ctx.ui.note('help') },
  { name: 'plan', key: 'plan', run: (ctx) => ctx.setMode(ctx.mode() === 'plan' ? 'build' : 'plan') },
  { name: 'compact', key: 'compact', run: (ctx) => { void ctx.chat.compact() } },
  {
    name: 'clear',
    key: 'clear',
    run: async (ctx) => {
      if (await ctx.ui.confirm('clear')) await ctx.chat.reset()
    }
  },
  { name: 'retry', key: 'retry', run: (ctx) => { void ctx.chat.retry() } },
  { name: 'stop', key: 'stop', run: (ctx) => ctx.chat.stop() },
  { name: 'turbo', key: 'turbo', run: (ctx) => ctx.prefs.toggle('turbo') },
  { name: 'web', key: 'web', run: (ctx) => ctx.prefs.toggle('webSearch') },
  {
    name: 'reasoning',
    args: 'fast|balanced|deep',
    key: 'reasoning',
    run: (ctx, arg) => {
      const level = arg.trim().toLowerCase()
      if (level === 'fast' || level === 'balanced' || level === 'deep') ctx.prefs.setReasoning(level)
      else ctx.prefs.toggleReasoning()
    }
  },
  { name: 'connect', args: 'venue', key: 'connect', run: (ctx, arg) => ctx.ui.openConnections(arg.trim() || undefined) },
  { name: 'attach', key: 'attach', run: (ctx) => ctx.ui.openAttach() },
  { name: 'cost', key: 'cost', run: (ctx) => ctx.ui.note('cost') },
  ...TAB_COMMANDS.map(([name, tab]): ChatCommand => ({ name, key: name, run: (ctx) => ctx.ui.setTab(tab) }))
]

export function findCommand(name: string): ChatCommand | undefined {
  const n = name.trim().toLowerCase()
  return CHAT_COMMANDS.find((c) => c.name === n)
}

/** `/name rest of line` → the command and its argument; null when the draft is not a single-line command. */
export function parseSlash(text: string): { command: ChatCommand; arg: string } | null {
  const t = text.trim()
  if (!t.startsWith('/') || t.includes('\n')) return null
  const m = /^\/([a-z]+)(?:\s+(.*))?$/i.exec(t)
  if (!m) return null
  const command = findCommand(m[1]!)
  return command ? { command, arg: (m[2] ?? '').trim() } : null
}

/** Commands whose name starts with the query (then contains it), in registry order. */
export function filterCommands(query: string, limit = 10): ChatCommand[] {
  const q = query.trim().toLowerCase()
  if (!q) return CHAT_COMMANDS.slice(0, limit)
  const starts = CHAT_COMMANDS.filter((c) => c.name.startsWith(q))
  const contains = CHAT_COMMANDS.filter((c) => !c.name.startsWith(q) && c.name.includes(q))
  return [...starts, ...contains].slice(0, limit)
}
