// Small transcript/attachment helpers, independent of generation prompts.

/** The "the user picked these backends" line for a chat turn — the widget-side
 *  counterpart to pinnedSummary(). A deployed backend already broadcasts to any widget
 *  over the widget bus (ctx.emit → widget_app_signals → `bus.broadcast(topic, …)`,
 *  see useAppSignals.ts; a converted bot keeps `bot:<id>`, an agent `agent:<id>`), but
 *  nothing tells the WIDGET-authoring model that channel exists — without this, the
 *  only way generated code ever calls `ctx.on('bot:<id>', …)` is if the model happens
 *  to already know the id. */
export function attachmentSummary(
  attachments: { kind: 'bot' | 'agent' | 'backend'; targetId: string; label: string; topic?: string }[]
): string {
  const noun = { bot: 'Bot', agent: 'Agent', backend: 'Backend' } as const
  const list = attachments
    .map((a) => `${noun[a.kind]} '${a.label}' — ctx.on('${a.topic ?? `${a.kind}:${a.targetId}`}', handler)`)
    .join('; ')
  return (
    `Wire this widget to react to live signals from: ${list}. These are broadcast channels, not ` +
    "request/response — register the handler once (e.g. in the widget's setup, not inside a " +
    "render loop) and read the delivered payload's own `topic` field to see which signal fired " +
    "(it carries the sender's configured label, not the channel name). Keep the widget's " +
    'existing behavior for anything not listed here.'
  )
}

/** Split a trailing "Options: A · B · C" line off an assistant chat reply into
 *  quick-reply buttons. Returns the visible message (line removed) and the parsed
 *  options. Requires ≥2 options; otherwise the text is returned untouched so a
 *  stray "Options:" mention in prose is never mangled. Pure + DOM-free (tested). */
export function parseAssistantOptions(reply: string): { content: string; options: string[] } {
  const text = reply ?? ''
  const lines = text.split('\n')
  let last = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.trim()) { last = i; break }
  }
  if (last < 0) return { content: text, options: [] }
  const m = lines[last]!.match(/^\s*(?:Options?|Opciones|Opções|Optionen)\s*:\s*(.+?)\s*$/i)
  if (!m) return { content: text, options: [] }
  const options = m[1]!
    // " · " is what the prompt asks for. Commas and slashes separate only when there is none:
    // with it, they are part of an option ("Yes, do it all", "Buy/sell view").
    .split(/[·•|]/.test(m[1]!) ? /\s*[·•|]\s*/ : /\s*[/,]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4)
  if (options.length < 2) return { content: text, options: [] }
  return { content: lines.slice(0, last).join('\n').trimEnd(), options }
}

/** An assistant reply as the NEXT turn must read it: with the choices it offered, which the
 *  transcript keeps as buttons. Without them "the second one" or "do it all" refers to
 *  nothing the model can see. */
export function replyWithOptions(m: { content: string, options?: string[] }): string {
  return m.options?.length ? `${m.content}\n\nOptions: ${m.options.join(' · ')}` : m.content
}
