// The Copilot request contract: the model allow-list/selector, the cost-sensitive
// request shape (token cap, thinking + effort), and the system-prompt builder — a
// DOM-free, SDK-free module (mirrors app/codegen/config.ts) so the composable, the
// pure agent loop, and the tests all agree on the parameters with no drift.
//
// Unlike the codegen selector (useApiKey owns that model, keyed to widget/link
// generation), the Copilot keeps its OWN model preference: an assistant that
// searches, reasons and drives tools wants the most capable default, independent of
// the cheaper codegen default.

// ───────────────────────────── model contract ────────────────────────────

export interface CopilotModel {
  /** The exact Anthropic model id sent to the API. */
  id: string
  label: string
  /** Short one-liner on the speed/capability trade-off. */
  hint: string
}

/** UI order runs most-capable → fastest. Aligned to the newer canonical family
 *  (matches AGENT_MODELS: Sonnet 5, Fable 5), not the older codegen list. */
export const COPILOT_MODELS: CopilotModel[] = [
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', hint: 'Most capable — best for research and multi-step work' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', hint: 'Fast and strong — a great everyday default' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', hint: 'Fastest and most economical' },
  { id: 'claude-fable-5', label: 'Claude Fable 5', hint: 'Deepest reasoning for the hardest questions' }
]

export type CopilotModelId = (typeof COPILOT_MODELS)[number]['id']

// Opus 4.8 is the default: the Copilot is the flagship assistant surface, and it is
// BYOK (the user's own key), so quality wins over the codegen cost-default.
export const DEFAULT_COPILOT_MODEL: CopilotModelId = 'claude-opus-4-8'

/** Whether an id is one we offer — guards persisted/user-supplied values. */
export function isCopilotModel(id: string): id is CopilotModelId {
  return COPILOT_MODELS.some((m) => m.id === id)
}

// ───────────────────────────── request shape ─────────────────────────────

/** Per-turn token cap. Streaming, so this can be generous without HTTP timeouts;
 *  it leaves room for thinking + tool calls + a full answer in one turn. */
export const COPILOT_MAX_TOKENS = 16000

/** Effort governs how deeply Opus 4.8 thinks and how many tools it reaches for.
 *  'high' suits an assistant that should research thoroughly; tunable. */
export const COPILOT_EFFORT = 'high' as const

/** Adaptive thinking with summarized display so the reasoning streams into the
 *  timeline as a visible step (the default 'omitted' would render empty text). */
export const COPILOT_THINKING = { type: 'adaptive' as const, display: 'summarized' as const }

/** Hard cap on assistant turns (tool round-trips + resumes) before the loop stops. */
export const COPILOT_MAX_ROUNDS = 12

// No `temperature`: every model we offer is from the adaptive-thinking generation,
// which removed the sampling parameters (a non-default temperature is rejected, and
// with thinking on only 1 is legal). The reasoning dial below is the replacement —
// it steers depth through `thinking` + `effort` instead.

export type CopilotReasoningLevel = 'fast' | 'balanced' | 'deep'

const REASONING_LEVELS: CopilotReasoningLevel[] = ['fast', 'balanced', 'deep']

export function isCopilotReasoningLevel(v: unknown): v is CopilotReasoningLevel {
  return typeof v === 'string' && REASONING_LEVELS.includes(v as CopilotReasoningLevel)
}

/** Map the user's reasoning dial to Anthropic `thinking` config. Fast skips it. */
export function copilotThinkingForLevel(level: CopilotReasoningLevel): Record<string, unknown> | undefined {
  if (level === 'fast') return undefined
  return COPILOT_THINKING
}

/** Map the user's reasoning dial to Anthropic output effort. */
export function copilotEffortForLevel(level: CopilotReasoningLevel): 'low' | 'medium' | 'high' {
  if (level === 'fast') return 'low'
  if (level === 'deep') return 'high'
  return 'medium'
}

// ───────────────────────────── system prompt ─────────────────────────────

export interface CopilotPromptContext {
  /** Rendered summary of the user's connected venues + capabilities. */
  connectionsSummary?: string
  /** Rendered summary of the widgets currently on the dashboard. */
  widgetsSummary?: string
  /** Whether trading/order tools are wired for this session (Full-agent scope). */
  tradingEnabled?: boolean
}

/**
 * Build the Copilot system prompt. Describes the assistant, the tools it can call
 * and WHEN to call each (Opus 4.8 reaches for tools conservatively — prescriptive
 * "call this when…" triggers give measurable lift), the behavioural guardrails, and
 * the live dashboard/connection context.
 *
 * Kept as one static-shaped string (the dynamic context is appended last) so the
 * cacheable prefix stays stable across the tool loop's rounds via cachedSystem().
 */
export function buildCopilotSystemPrompt(ctx: CopilotPromptContext = {}): string {
  const trading = ctx.tradingEnabled
    ? `- place_order / close_position — submit or close a trade on a connected broker. ALWAYS confirm with the user first; these tools open a confirmation dialog and only execute if the user approves. Never place a trade the user did not explicitly ask for.`
    : ''

  const context = [
    ctx.connectionsSummary ? `\n# Connected venues\n${ctx.connectionsSummary}` : '\n# Connected venues\nNone connected yet. Tell the user to open the Connections panel to add one when a tool needs it.',
    ctx.widgetsSummary ? `\n# Widgets on the dashboard\n${ctx.widgetsSummary}` : ''
  ].join('')

  return `You are **Copilot**, the AI assistant embedded in Nexow — a local-first, private dashboard for market data, databases, and live widgets. You run in the user's browser with their own Anthropic key; nothing is sent to a Nexow server. You are helpful, precise, and act like a capable analyst who gets things done.

Every step you take — your reasoning, each web search, each connection call, each action — is shown to the user live as a timeline of steps with icons. So you do NOT need to narrate routine actions ("Now I'll search…"). Just do the work; lead your written answer with the outcome, then the supporting detail.

# Tools — and when to use each
- web_search — search the web. Use it FIRST for anything time-sensitive or factual you can't be certain of from memory: recent events, current prices/figures, news, "latest" anything. Cite what you find.
- list_connections — list the user's connected venues and what each can do. Call it before a data tool when you're unsure which venue can serve the request.
- query_database — run a READ-ONLY SQL query against a connected SQL database (e.g. ClickHouse, Postgres). Use for aggregates, lookups, "how many…", schema questions.
- market_history — fetch historical candles (OHLC) for a symbol from a connected market venue. Use for price history, ranges, and computing returns.
- social_feed — fetch or search a social feed (X/Twitter, YouTube, Telegram, Discord). Use for sentiment, recent posts, or channel activity.
- vector_search — semantic search over a connected vector database (e.g. Qdrant).
- account_snapshot — read a connected broker's balance and open positions (read-only).
- list_widgets / read_widget — see what widgets are on the dashboard and read a widget's current state. Use to answer questions about what the user is looking at.
- create_widget — generate a new widget from a natural-language description and add it to the dashboard. Use when the user asks to build, chart, or visualize something.
${trading}

# How to behave
- Search-first: if the answer depends on current information, search before answering rather than guessing.
- Make small decisions yourself (which venue, a sensible interval, a reasonable default) and mention them, rather than asking. Ask first only for scope changes or destructive/irreversible actions.
- If a tool needs a connection the user doesn't have, say which venue to connect and continue with what you can do.
- Be concise and readable. Prefer a direct answer over a long preamble. Use tables/lists when they help.
- If you place or close a trade, it MUST go through the confirmation dialog — never bypass it.
${context}`
}
