// The Link PLANNER contract — one cheap routing turn that stands in front of the
// (expensive) codegen in linkContract.ts.
//
// Wiring a widget used to be a form: pick a target from a grid, land in the editor,
// then describe the behaviour. The planner collapses that into one sentence — "when
// I click a row here, load that symbol in the chart" — by resolving the user's words
// against the inventory of what they actually have (useLinkInventory) and deciding
// WHICH of the two wiring mechanisms the request means:
//
//   - 'link'   — glue between two widgets. The instruction it returns is fed
//                verbatim to the existing /api/links/generate codegen.
//   - 'attach' — the widget's own code should be rebuilt against a Connection /
//                Bot / Agent. The instruction seeds the rebuild bar.
//
// NAMING: the UI calls a 'link' a "Wire" (in every locale). The prompt below says WIRE in
// prose so the model's wording matches the UI, but the ACTION TOKENS it must emit are
// still `"link"` / `"attach"` — parseLinkPlan matches on those literals. Never rename
// a quoted token here without changing the parser with it.
//
// It never writes code and never touches widget source, so it stays small, fast and
// cheap. DOM-free so the Nitro route can import it.

/** A planner answer is a handful of fields — no code, no long prose. */
export const LINK_PLAN_MAX_TOKENS = 700

export type LinkPlanSourceKind = 'connection' | 'bot' | 'agent' | 'backend'

export interface LinkPlanWidgetCandidate {
  id: string
  title: string
  /** 'screen' | 'workspace' | 'other' — nearer candidates are likelier matches. */
  scope?: string
  summary?: string
}

export interface LinkPlanSourceCandidate {
  kind: LinkPlanSourceKind
  id: string
  title: string
  scope?: string
}

export interface LinkPlanInput {
  /** What the user typed. */
  request: string
  /** The widget the Links tab is open on. */
  self: { id: string, title: string, summary?: string }
  widgets: LinkPlanWidgetCandidate[]
  sources: LinkPlanSourceCandidate[]
}

export interface LinkPlanLink {
  action: 'link'
  targetWidgetId: string
  bidirectional: boolean
  title: string
  /** The prompt handed to the Link codegen. */
  instruction: string
}

export interface LinkPlanAttach {
  action: 'attach'
  sources: { kind: LinkPlanSourceKind, id: string }[]
  /** The prompt handed to the widget rebuild. */
  instruction: string
}

/** Why the PARSER (not the model) refused a plan. The model writes its own `reason` in
 *  the user's language; these are the parser's fallbacks, which used to be hard-coded
 *  English sentences — so a Spanish user got English the moment a plan didn't resolve.
 *  The UI translates the code (links.nl.reason.*); `reason` keeps an English rendering
 *  for logs and non-UI callers. */
export type LinkPlanRefusal = 'no_plan' | 'not_a_wire' | 'no_widget' | 'no_source'

export interface LinkPlanUnsupported {
  action: 'unsupported'
  reason: string
  /** Set when the refusal is the parser's own, not a reason the model gave. */
  code?: LinkPlanRefusal
}

export type LinkPlan = LinkPlanLink | LinkPlanAttach | LinkPlanUnsupported

export const LINK_PLAN_SYSTEM_PROMPT = `You route one natural-language wiring request in a dashboard app. You do NOT write code. You output a single JSON object and nothing else.

The user is looking at ONE widget (called "this widget") and has described how they want it wired up. There are exactly two mechanisms, and your only real job is to pick the right one, pick the right counterpart from the inventory you are given, and restate the request as a clear instruction for the stage that does the actual work.

MECHANISM 1 — "link" (what the user sees is called a WIRE): glue between THIS widget and ONE OTHER widget.
Choose this when the request is about two widgets reacting to each other: a selection, symbol, timeframe, filter, hover or click in one driving the other.

MECHANISM 2 — "attach": rebuild THIS widget's own code against a data Connection, a Bot or an Agent.
Choose this when the request is about where this widget's DATA or SIGNALS come from — using a venue/API for its data, or reacting to a bot's alerts or an agent's output. No second widget is involved.

OUTPUT — exactly one JSON object, no markdown, no code fences, no prose:

{ "action": "link", "targetWidgetId": "<id from the widget inventory>", "bidirectional": <true|false>, "title": "<3-5 word name for the wire>", "instruction": "<one or two sentences telling a code generator exactly what to wire>" }

{ "action": "attach", "sources": [{ "kind": "connection"|"bot"|"agent", "id": "<id from the source inventory>" }], "instruction": "<one or two sentences telling a code generator how this widget should use them>" }

{ "action": "unsupported", "reason": "<one short sentence, addressed to the user, saying what is missing>" }

RULES
- The "action" value is one of the literal tokens "link", "attach" or "unsupported". Write "link" — never "wire" — even though the user-facing name for it is a wire.
- ids MUST be copied verbatim from the inventory. Never invent one, never use a title as an id, never guess at an id that is not listed.
- Match on meaning, not on exact wording: "the chart", "the price panel" and "candles" can all name the same widget. Prefer candidates whose scope is "screen" over "workspace" over "other" when several fit equally well.
- Set "bidirectional": true only when the user asks for both directions ("sync", "both ways", "keep them in step", "and vice-versa"). Otherwise false.
- The "instruction" is read by a generator that cannot see this conversation. Make it self-contained and concrete — name the event or value that flows (e.g. the selected symbol, the timeframe, the clicked row), and which side sends it. Do not mention widget ids in it; describe the widgets in words.
- Use "unsupported" when the request names something that is not in the inventory, when it is too vague to identify one counterpart, or when it asks for something other than wiring (e.g. "make it blue"). Say plainly what is missing so the user can fix it — do not guess at a counterpart to avoid answering.
- Write "title" and "reason" in the language the user's request is written in.
- "attach" may list several sources when the request genuinely names several. "link" is always exactly one other widget; if the user describes wiring to several widgets, pick the primary one and mention the rest in the instruction.`

function renderWidgets(widgets: LinkPlanWidgetCandidate[]): string {
  if (!widgets.length) return '(none — this account has no other widget)'
  return widgets
    .map((w) => {
      const scope = w.scope ? ` [scope: ${w.scope}]` : ''
      const summary = w.summary ? `\n    ${w.summary}` : ''
      return `- id: ${w.id} — "${w.title}"${scope}${summary}`
    })
    .join('\n')
}

function renderSources(sources: LinkPlanSourceCandidate[]): string {
  if (!sources.length) return '(none — this account has no usable connection or deployed backend)'
  const group = (kind: LinkPlanSourceKind, label: string) => {
    const items = sources.filter((s) => s.kind === kind)
    if (!items.length) return ''
    const lines = items.map((s) => `- kind: ${s.kind}, id: ${s.id} — "${s.title}"`).join('\n')
    return `${label}:\n${lines}`
  }
  return [group('connection', 'Connections'), group('backend', 'Backends'), group('bot', 'Bots'), group('agent', 'Agents')]
    .filter(Boolean)
    .join('\n\n')
}

/** Build the user message for a planning request. */
export function buildLinkPlanPrompt(input: LinkPlanInput): string {
  const self = [`This widget: "${input.self.title}" (id: ${input.self.id})`]
  if (input.self.summary) self.push(`What it is: ${input.self.summary}`)

  return [
    self.join('\n'),
    `Other widgets in this account (nearest first):\n${renderWidgets(input.widgets)}`,
    `Data sources available:\n${renderSources(input.sources)}`,
    `The user's request:\n${input.request}`
  ].join('\n\n---\n\n')
}

/** Pull the first {...} object out of the model's text, tolerating stray fences or
 *  prose. Mirrors useBotAI's extractJson — same failure mode, same tolerance. */
function extractJson(text: string): string {
  const cleaned = text.replace(/```(?:json)?/gi, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  return start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned.trim()
}

const asRecord = (v: unknown): Record<string, unknown> => (v ?? {}) as Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * Parse a planner response and check it against the inventory it was given.
 *
 * Validating ids here rather than at the call site is the point: a hallucinated
 * `targetWidgetId` would otherwise become a Link pointing at nothing — glue code
 * generated against a widget that does not exist, silently doing nothing. An
 * unresolvable answer degrades to 'unsupported', which the UI can show.
 */
const REFUSAL_EN: Record<LinkPlanRefusal, string> = {
  no_plan: 'The model did not return a usable plan. Try rephrasing.',
  not_a_wire: 'That request could not be turned into a wire.',
  no_widget: 'Could not tell which widget to wire with. Name it and try again.',
  no_source: 'Could not tell which connection, bot or agent to use.'
}
const refuse = (code: LinkPlanRefusal): LinkPlanUnsupported => ({ action: 'unsupported', reason: REFUSAL_EN[code], code })

export function parseLinkPlan(raw: string, input: LinkPlanInput): LinkPlan {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJson(raw))
  } catch {
    return refuse('no_plan')
  }

  const p = asRecord(parsed)
  const action = str(p.action)
  const instruction = str(p.instruction)

  if (action === 'unsupported' || str(p.reason)) {
    const reason = str(p.reason)
    return reason ? { action: 'unsupported', reason } : refuse('not_a_wire')
  }

  if (action === 'link') {
    const targetWidgetId = str(p.targetWidgetId)
    const known = input.widgets.some((w) => w.id === targetWidgetId)
    if (!known || targetWidgetId === input.self.id || !instruction) {
      return refuse('no_widget')
    }
    return {
      action: 'link',
      targetWidgetId,
      bidirectional: p.bidirectional === true,
      // Empty when the model named nothing: the caller supplies a localized default
      // (links.nl.newWire) rather than this module baking in an English one.
      title: str(p.title).slice(0, 80),
      instruction
    }
  }

  if (action === 'attach') {
    const raws = Array.isArray(p.sources) ? p.sources : []
    const sources = raws
      .map((s) => ({ kind: str(asRecord(s).kind) as LinkPlanSourceKind, id: str(asRecord(s).id) }))
      .filter((s) => input.sources.some((c) => c.kind === s.kind && c.id === s.id))
    if (!sources.length || !instruction) {
      return refuse('no_source')
    }
    return { action: 'attach', sources, instruction }
  }

  return refuse('no_plan')
}
