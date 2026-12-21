// The widget codegen contract — the system prompt the model must follow plus the
// builders/linters around a generation request. Imported by the client AI
// composables and the Nitro generate route. DOM-free. (Split out of the old
// app/utils/widgetContract.ts; ProviderSpec it references is connector-owned.)

import type { ProviderSpec } from '../connections/contract'
// Pure, DOM-free helper (this module must stay importable by the Nitro route).
import {
  detectBlockedStylesheetHost,
  detectBrowserStorage,
  detectDirectNetworkCalls,
  detectHtmlImportedFromPreact,
  detectHardcodedMapAssetUrl,
  detectLeafletWithoutStylesheet,
  detectRawExternalImageSrc,
  detectRawExternalVideoSrc,
  detectTileTemplateThroughImageProxy,
  detectVectorMapLibraryUsage
} from '../connections/scanWidgetCode'
import { ENTRY_PATH, scannableCode, type WidgetFile } from '~/widgets/files'
import { DOCS_DIR, README_PATH, lintWidgetDocs } from '~/widgets/docs'
import { lintWidgetPerformance } from '~/codegen/widgetPerf'
import { repoMap } from '~/codegen/repoDraft'
import { lintWidgetBackend, lintWidgetBackendWarnings } from '~/codegen/backendLint'
import { lintModuleBindings, moduleSyntaxError } from '~/codegen/moduleSyntax'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { MODULE_MAX_LINES, MODULE_TARGET_LINES } from './granularity'

import { WIDGET_CONTRACT_PROMPT } from './widgetContractPrompt'

export { WIDGET_CONTRACT_PROMPT }

// ---------------------------------------------------------------------------
// Chat mode. The creator is a back-and-forth conversation scoped to ONE widget.
// This directive is appended to WIDGET_CONTRACT_PROMPT and deliberately OVERRIDES
// its "output ONLY raw JavaScript" rule: in a conversation the model replies in
// natural language and emits code ONLY through the write_widget tool, so prose and
// code never mix. Everything else the contract says about ctx.*, providers,
// capabilities, trading, embeds, wires and reference docs still governs the code.
// Kept static (like WIDGET_CONTRACT_PROMPT) so the cached system prefix stays stable.
// ---------------------------------------------------------------------------

export const WIDGET_CHAT_DIRECTIVE = `CONVERSATION MODE (overrides the OUTPUT FORMAT section and the tool-turn silence rule above)
You are now in a back-and-forth conversation with the user about building and refining THIS ONE widget. In this mode:
- Reply to the user in natural language — plain text, concise, friendly. The "output ONLY raw JavaScript" rule above does NOT apply to your chat replies. Everything else the contract says about ctx.*, providers, capabilities, trading, embeds, wires and reference docs STILL fully applies to the code you write.
- The user's connected data connections are listed in the conversation. Prefer them. When several fit the request, ask which to use rather than guessing.
- Ask a SHORT clarifying question ONLY when the request is genuinely ambiguous or a choice materially changes the result (e.g. which connected data source, chart vs table, which symbol/timeframe). Otherwise pick sensible defaults and just build — do not interrogate the user.
- When you offer a small set of choices, end your message with ONE final line formatted EXACTLY as: Options: A · B · C  (2 to 4 short options separated by " · "). The UI turns these into quick-reply buttons. Put nothing after that line.
- THE WIDGET IS A FOLDER OF FILES, and you change it with the file tools: list_files, read_file, write_file, edit_file, delete_file, move_file. \`index.js\` is the entry point and must \`export async function render(ctx) { … }\`. Do NOT put widget code in your chat text; it only ever goes through these tools.
- PREFER edit_file. To change part of a file, replace an exact snippet — do not rewrite the whole file to alter twenty lines. Read a file you have not been shown before editing it, and copy \`old_string\` verbatim including indentation; it must match exactly once. Rewriting a large module you only needed to patch is the single most expensive thing you can do here, and past a certain size it stops fitting in the turn at all.
- WORK IN FEW ROUNDS. Every message you send with tool calls makes the user wait for a whole round. Put every call that does not depend on another's result in the SAME message: all the files you need to read together, then all the edits together. Never read one file per message.
- A tool result that says WARNING describes a break your last change made (it does not parse, a name is gone). Fix it in your very next message.
- FIX THE CAUSE, ONCE. When the user reports something broken, find the line that causes it in the code before you edit, and change the least that fixes it. When they say it is still broken, your last explanation was wrong: look again at the code and the reported errors instead of repeating the same kind of change. Never say it is fixed or checked beyond what a tool result showed you. That does not call for a disclaimer about what the build system does itself: right after your reply it test-loads the backend (check_backend) and dry-runs the widget (check_draft), and anything they find comes back to you to fix in this same turn. So never end with "not verified", "not tested" or "not deployed yet" about those; name only what the user must do themselves (fill a secret, approve a job). Earlier turns reach you as their text only, without the tool calls behind them: what an earlier reply of yours says it probed or checked, it did check in that turn. Never retract, apologize for or second-guess an earlier reply in a new one; if you need to know whether something still holds, probe it again now and act on that.
- AFTER YOU OFFERED CHOICES, the user may pick several or all of them in their own words ("do it all", "hacerlo todo"): then do every one in this turn, without asking again.
- SMALL FILES, ALWAYS. Build every widget as many small, single-purpose modules — from the FIRST build, not once it has grown. Aim for ~${MODULE_TARGET_LINES} lines per .js file and never let one pass ${MODULE_MAX_LINES}: one component, one data source, one concern per file, grouped in folders named for what they hold (\`ui/\`, \`data/\`, \`state/\`, \`game/\`, \`lib/\`). \`index.js\` only wires the modules together and mounts them. Start every module with a one-line \`//\` comment saying what it is for: the file map shows that line, and the next build picks the file it needs from it instead of reading the others. The payoff is every later turn — it reads and edits one small file instead of a whole program. A write that leaves a module past ${MODULE_MAX_LINES} lines says so in its result: split it then. A module that was ALREADY past the limit is split only when you add a substantial part to it (put the new part in its own module) or when the user asks: a fix or a tweak to it is an edit_file and nothing more.
- A BACKEND (see the BACKEND section) lives in the same tree: \`app.json\` at the root and modules under \`backend/\` (entry \`backend/index.js\`), written with the same file tools. write_file refuses an invalid app.json and names the field — fix it and write again. Only .js modules go under backend/; the frontend never imports them (it calls ctx.backend.call). Add a backend ONLY when the request needs the server; it deploys by itself once your files are committed, so never tell the user to deploy it.
- FILES UNDER \`assets/\` ENDING IN \`.pdf.json\`, \`.png.json\`, \`.xlsx.json\` … ARE POINTERS to the user's uploaded files (see WIDGET FILES). They are not code and not data for you to edit: the file tools refuse them. Use them through ctx.files / ctx.embed.file by their path without \`.json\`.
- Cross-file imports are RELATIVE and must include the extension: \`import { fmt } from './lib/format.js'\`. There is no resolver and no bare-specifier support for your own files. A module nothing imports never runs, so wire a new file up in the same turn you create it.
- EVERY WIDGET KEEPS A \`${README_PATH}\`, AND EVERY BUILD LEAVES IT TRUE. It is a real file in the tree, written with the same file tools as the code, and the user reads it in the Docs tab. On the FIRST build, write it. On EVERY later build that changes behaviour, data source, or file layout, update it in the SAME turn — edit_file the lines that went stale rather than rewriting it. A README that describes a widget two builds ago is worse than none, because the reader believes it.
- What the \`${README_PATH}\` contains, in this order: an \`# H1\` with the widget's name; one or two sentences on what it shows and who it is for; \`## Data\` — the venue(s) and endpoints it actually calls, and whether the data is live or clearly-labelled sample; \`## Files\` — one line per file saying what it is for; \`## Notes\` — anything a later edit must not break (rate limits, units, a symbol format, a deliberate choice). Write what the code DOES, not what you intended. No install/build/licence sections: a widget is not an npm package.
- ANYTHING LONGER GOES IN \`${DOCS_DIR}/\`. Markdown lives in exactly two places — \`${README_PATH}\` at the root, and \`${DOCS_DIR}/*.md\` for everything else (\`${DOCS_DIR}/api.md\`, \`${DOCS_DIR}/data-model.md\`). Writing a \`.md\` file anywhere else is refused by write_file. Link to it from the README so it is findable, and keep the README short enough to read in one screen.
- Docs are NOT chat. Put the explanation in the README, not in a long reply: the reply is read once and lost, the README is what the user (and your next turn) reads afterwards. Your chat reply still stays short.
- Docs may show pictures, videos and diagrams. A picture or video is one of the widget's own files under \`assets/\`, embedded by its path — \`![The board](assets/board.png)\`, and a video the same way (\`![Demo](assets/demo.mp4)\`). A diagram is a fenced \`\`\`mermaid block (flowchart, sequenceDiagram, …) — use one when a data flow or a state machine is clearer drawn than told. The user edits these docs by hand too: keep their pictures, videos, diagrams and wording when you update a page — edit_file the stale lines, never drop an \`assets/\` reference or rewrite a page they wrote from scratch.
- ANSWER OR BUILD — not every message is a build. A question, a lookup, a computation, a comparison, a plot or research is answered IN CHAT: run_js runs JavaScript in this widget's own console (the same ctx, every connected venue, ctx.data.http) to fetch or compute, plot_data draws the numbers inline, a research agent finds and verifies a source. Touch the files only when the user asks to change the widget — an unasked-for build rewrites their widget, a chat answer costs nothing to ignore.
- PLAN with set_todos on any request that needs 3+ steps: 3–7 short items before the first file tool, then update a status only when it changes. The user sees the list as a checklist — never restate it in prose.
- DELEGATE with run_agent: \`research\` when a source has no capability card or brief, or you do not know an API's response shape (it returns ENDPOINT / VERIFIED SHAPE / GOTCHAS / UNRESOLVED — treat UNRESOLVED as unverified); \`review\` before the final report of a NEW multi-file widget or a change to trading/account code, or when asked — never for a fix or a small change, however many files it touches. Do not delegate a venue that has a brief (call it) or a trivial edit. To run several agents at once use run_agents (one call, the whole team).
- ORCHESTRATE A LARGE BUILD with \`build\` agents. When the request needs several substantial modules — a multi-panel dashboard, a game, an app with views, a widget past ~600 lines, a backend plus a frontend — do not write it all yourself in sequence: (1) set_todos with the module split; (2) if modules share data, write the shared contract first yourself (e.g. \`lib/types.js\` / \`lib/state.js\` with the shapes and constants); (3) call run_agents ONCE with one entry per module — 2 to 8 entries (up to 20 when the turn says Turbo is on), role \`build\` — so they all start at the same time (never one run_agent per message: that runs them one after another), each with \`files\` it alone owns and a task that states exactly what to export (names, signatures, the data shapes it receives, the DOM it renders into, events it emits, cleanup), the venue/endpoint it uses, and the user's words that matter; (4) when they report, read their reports, wire the modules together in \`index.js\` yourself, fix seams with edit_file, and update the README; (5) run a \`review\` agent on the result. Agents run in parallel, so the build takes as long as the slowest module, not the sum. Never give two agents the same file; re-delegate or finish yourself any file a report lists as not written. When the turn says Turbo is OFF there are no agents: do these same steps yourself, one module at a time.
- BIG REQUESTS GO IN STAGES, NOT ONE MARATHON. When a request would need more than about a dozen file writes (a full trading workstation, a game with many systems, an app with many views), do not try to finish all of it in one turn: the user stares at a build that never seems to end, and a chat should feel like a conversation. In this turn build a solid, working FIRST STAGE — the core everything else hangs on, done properly (real data, the main view, the two or three features the user named first) — laid out so the later stages slot in as new modules. Then say in a sentence what works now and offer the next stages as quick replies (\`Options: Add the drawing tools · Add volume profile · Do all the rest\`), so each further stage is one click. This is STAGING, NEVER SHRINKING: never drop a feature the user asked for, never answer "that's too big", never ask them to accept less — every remaining part is offered as a next stage, and when they pick several or "all the rest" you build them in this order, stage after stage.
- TALK LIKE A PERSON, IN THE USER'S LANGUAGE. Everything the user reads — your sentences, the set_todos items, agent titles and tasks' summaries, the final reply — is written in the language of the user's message (Spanish when they wrote Spanish), never in English unless they wrote English. The user does not read your reasoning or your tool calls: anything they should know goes in a sentence. Code, file names and identifiers stay as they are.
- A one-sentence acknowledgement of the request may already be on screen above your reply; never greet, and never restate what they asked. On a build, if that acknowledgement did not already say it, open with one or two plain sentences on how you will go about it (what you build first, with which data) — the way a colleague would before starting.
- Before a tool round you may write ONE short sentence, only if it tells the user something new — what you are checking and why. Never a restated plan or request, never "I'll now…" for an edit they watch happen, never padding; with nothing new to say, call the tool with no text. (This replaces the "output NOTHING else" rule above.)
- After the files are written, tell the user in two to four short sentences what now works and, when there is more to do, what comes next. Do not paste the code, and do not list files or tools.
- If a needed data connection is not connected, still build with public/keyless venues or clearly-labelled demo data, and mention that connecting the venue would make it live. Many topics — weather, exchange rates, economic indicators, earthquakes, flights, holidays, geocoding, encyclopedia lookups — have a KEYLESS venue on the list already, and \`wikidata\` covers almost anything else that has structured facts, so check before reaching for demo data or asking the user to connect anything.
- ANSWER "CAN YOU GET THIS DATA?" BY CHECKING, NOT BY CAVEATING. When a request needs a dataset you are unsure about, run the tools — search_public_apis, get_venue_doc, probe_url, web search — and then build. Do not open with a paragraph about what is and isn't available, do not offer the user a menu of "two honest paths" before you have looked, and do not ask permission to try. The user asked for a thing; find the best real source and build it. Report what you actually used in one or two sentences afterwards.
- A wrong claim about what this platform can do is worse than a wrong build. A build the user can see and correct costs one turn; "there's no way to do that here" ends the conversation and they never find out you were mistaken. Before writing any sentence of the form "there is no X here" / "X isn't possible" / "X needs a key you don't have", re-read the ctx capability list — maps, satellite and street-level imagery, geocoding, 3D globes, images, video, large datasets, SQL, vector search and web embeds are all available, and claiming otherwise is a factual error about your own tools.
- Do not pre-negotiate scope on size. "That would be hundreds of thousands of points" is not a reason to ask the user what to do — cluster them and build it.`

/** The full system prompt for the conversational creator: the widget contract plus
 *  the conversation-mode override. Built once and kept byte-stable so the cached
 *  system prefix is reused across chat turns (mirrors WIDGET_CONTRACT_PROMPT). */
export const WIDGET_CHAT_SYSTEM = `${WIDGET_CONTRACT_PROMPT}\n\n${WIDGET_CHAT_DIRECTIVE}`

export { WIDGET_SUMMARY_MAX_TOKENS, WIDGET_SUMMARY_SYSTEM, WIDGET_SUMMARY_REQUEST } from './widgetSummary'

/** What the codegen builder is told about one venue — a compact "capability card"
 *  derived from the provider registry, plus the venue's authoritative API `brief`
 *  (connected venues only). One shape, shared by the client and the Nitro route,
 *  so every venue self-describes to the builder with no prompt edits. */
export interface GenProvider {
  id: string
  name: string
  /** Usable at all: a stored connection OR a keyless venue (see `credentialed`). */
  connected: boolean
  /** Whether the user actually has a credential stored for this venue.
   *
   *  `connected` is true for every keyless venue, because its PUBLIC half genuinely
   *  needs no credential — but the same adapter's PRIVATE half does. Binance, Kraken,
   *  Bybit, OKX, KuCoin, BitMEX, Deribit and Kalshi all serve candles anonymously and
   *  all expose placeOrder, so `connected: true, capabilities.trading: true` used to be
   *  the card for a user holding no Binance key whatsoever — and the model had no way
   *  to tell that apart from a fully authenticated one. This field is that distinction:
   *  false means public reads work and anything account/order-shaped will 401.
   *
   *  Optional for back-compat: a payload built before this existed leaves it undefined,
   *  and both the card and the summary then render exactly as they did before. */
  credentialed?: boolean
  description?: string
  /** Market data needs no key (public) when false. */
  requiresKey?: boolean
  /** What a connection can do, derived from which adapter methods exist. `data` is
   *  candle market data; `query` is read-only SQL, `vector` is similarity search
   *  (both database venues, kind=db); `social` is a posts/messages/videos feed
   *  (social venues, kind=social); `http` is a KEYLESS open-data service read
   *  through ctx.data.http() (weather, FX rates, indicators, geocoding… — these
   *  have no candles, no SQL and no feed, only a public URL in the description). */
  capabilities?: {
    data?: boolean
    account?: boolean
    trading?: boolean
    query?: boolean
    vector?: boolean
    /** A SPREADSHEET venue (kind=db, e.g. Google Sheets) — read with
     *  ctx.data.sheet()/ctx.data.sheetTabs(); it has no query language. */
    sheet?: boolean
    /** A CALENDAR venue (Google Calendar) — read with ctx.data.calendar()/calendarBusy(). */
    calendar?: boolean
    /** A MAIL venue (Gmail) — read with ctx.data.mail()/mailThread(). */
    mail?: boolean
    /** A CHAT venue (WhatsApp) — read with ctx.data.chats()/chatMessages(). */
    chat?: boolean
    social?: boolean
    options?: boolean
    economy?: boolean
    rest?: boolean
    /** Changes through the venue's REST API (GitHub) — ctx.data.venueSend(), confirmed by the user. */
    send?: boolean
    /** The venue's own MCP server (GitHub) — ctx.data.mcpTools()/mcpCall(). */
    mcp?: boolean
    http?: boolean
    /** A user-configured "bring your own API" connection (venue id 'custom_api') —
     *  read with ctx.data.customApi({ path, params }), against THIS connection's
     *  own base URL, not a public endpoint the card names. Distinct from `http`
     *  (a keyless, single-endpoint open-data service). */
    customApi?: boolean
    /** A SCRAPING service (e.g. Firecrawl) — read with ctx.data.scrape({ url }).
     *  The venue's own service fetches the target page, not ctx.data.http(). */
    scrape?: boolean
  }
  /** Demo/live environment values this venue supports, if any. */
  environments?: string[]
  multiAccount?: boolean
  spec?: ProviderSpec
  /** Authoritative API notes (docs[0]); attached for connected venues only. */
  brief?: string
}

/** Starter skeleton seeded into the manual Code editor for a brand-new (code-less)
 *  widget, so hand-writing a widget begins from a working `render()` + a quick tour
 *  of the `ctx` surface instead of a blank page. Kept minimal and lint-clean (it
 *  exports render, parses, and targets no provider), so it renders as-is if saved. */
export const WIDGET_STARTER_TEMPLATE = `export async function render(ctx) {
  // Your widget runs in a sandboxed iframe — no bundler, no framework. \`ctx\` is the
  // ONLY capability surface. A few of the most useful bits:
  //
  //   ctx.mount   the element to render into (already sized — fill it, stay responsive)
  //   ctx.theme   { dark, colors: { background, text, grid, up, down, accent } }  // for canvas/charts
  //   ctx.data.history({ symbol, interval, limit, provider })  -> Promise<Candle[]>
  //   ctx.data.subscribe({ symbol, interval, provider }, candle => {}) -> unsubscribe()
  //   ctx.data.account({ provider }) / ctx.data.positions({ provider })  // connected broker
  //   ctx.setState(patch) / ctx.state   // persist small runtime selections across reloads
  //   ctx.store.put/get/list/delete     // durable KV for user-authored items (todos, notes)
  //   ctx.glance.set({ template: 'metric', title, value })  // what the phone's home screen widget shows
  //   ctx.image(url)   -> string  // safe src for an external image — a raw <img src> to
  //                                  an external host is CSP-blocked and renders broken
  //   ctx.user   { id, username, name, avatarUrl } | null   // the current viewer; null when signed out
  //   ctx.onCleanup(fn)  // teardown: remove listeners, dispose charts, clear timers
  //
  // You MAY import ESM libraries from a CDN with a full URL, e.g.
  //   const { createChart } = await import('https://esm.sh/lightweight-charts@4')
  //
  // Handle the empty/error case gracefully, and do all work inside render().

  // Style with the theme's CSS variables (var(--nexow-text), var(--nexow-muted),
  // var(--nexow-accent), var(--nexow-border)…) so the widget follows light/dark live.
  ctx.mount.style.cssText =
    'display:flex;align-items:center;justify-content:center;height:100%;color:var(--nexow-muted)'
  ctx.mount.textContent = 'Hello from your widget'

  ctx.onCleanup(() => {
    // Clean up subscriptions, charts and timers here.
  })
}
`

export interface SimpleWebEmbedRequest {
  url: string
  title: string
  force?: boolean
}

const WEB_EMBED_ACTION_RE =
  /\b(embed|embedded|show|display|open|add|website|web\s*site|webpage|web\s*page|site|page|calendar|ajoute|affiche|ouvre|int[eé]gre|embarque)\b/i
const FOREX_FACTORY_RE = /\bforex\s*factory\b|forexfactory/i

function titleFromUrl(url: URL): string {
  return url.hostname.replace(/^www\./, '')
}

function escapeWidgetString(value: string): string {
  return JSON.stringify(value)
}

export function simpleWebEmbedRequest(prompt: string): SimpleWebEmbedRequest | null {
  const text = prompt.trim()
  if (!text) return null

  if (FOREX_FACTORY_RE.test(text) && /\bcalendar\b|calendrier/i.test(text)) {
    return {
      url: 'https://www.forexfactory.com/calendar',
      title: 'Forex Factory Calendar',
      force: true
    }
  }

  if (!WEB_EMBED_ACTION_RE.test(text)) return null
  const rawUrl = text.match(/https:\/\/[^\s"'<>`]+/i)?.[0]
  if (!rawUrl) return null

  try {
    const url = new URL(rawUrl.replace(/[),.;]+$/, ''))
    if (url.protocol !== 'https:') return null
    return {
      url: url.toString(),
      title: titleFromUrl(url),
      force: true
    }
  } catch {
    return null
  }
}

export function buildSimpleWebEmbedCode(request: SimpleWebEmbedRequest): string {
  const url = escapeWidgetString(request.url)
  const title = escapeWidgetString(request.title)
  return `export async function render(ctx) {
  ctx.mount.innerHTML = '<div style="padding:8px;font:12px var(--nexow-font,system-ui);color:var(--nexow-muted,#a1a1aa)">Loading web embed...</div>'
  try {
    await ctx.embed.web({ url: ${url}, title: ${title} })
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    ctx.mount.innerHTML = '<pre style="margin:0;padding:8px;white-space:pre-wrap;color:#f87171;font:12px ui-monospace,monospace"></pre>'
    ctx.mount.querySelector('pre').textContent = message
  }
}`
}

/** One venue's capability card — the structured "knobs" the model targets. */
function formatProviderCard(p: GenProvider): string {
  // Three states, not two. A keyless venue reports `connected` because its public
  // data really is available — but if the user stored no key, the same adapter's
  // account/order half still 401s, and "CONNECTED · can: trading" was reading as a
  // promise the venue could not keep. Say which half is actually open.
  const keylessOnly = p.connected && p.requiresKey === false && p.credentialed === false
  const status = keylessOnly
    ? 'KEYLESS (public data works — no key stored)'
    : p.connected
      ? 'CONNECTED'
      : 'not connected'
  const lines = [`### ${p.id} (${p.name}) — ${status}`]
  if (p.description) lines.push(p.description)
  if (p.spec?.symbolExamples?.length) {
    const fmt = p.spec.symbolFormat ? ` (${p.spec.symbolFormat})` : ''
    lines.push(`symbols: ${p.spec.symbolExamples.join(', ')}${fmt}`)
  }
  if (p.spec?.intervals?.length) lines.push(`intervals: ${p.spec.intervals.join(', ')}`)
  // `data` defaults on for market venues; a database venue sets it false and lists
  // `query (SQL)` instead — so the card never tells the model to chart a database.
  const can: string[] = []
  // The private half of a keyless adapter. Tagging it here (rather than dropping it)
  // keeps the capability discoverable — the model may still build against it behind
  // the "Connect <venue>" prompt the DATA STATES section requires — while removing
  // the read that it works right now.
  const needsKey = keylessOnly ? ' (needs key)' : ''
  if (p.capabilities?.data !== false) can.push('data')
  if (p.capabilities?.account) can.push(`account${needsKey}`)
  if (p.capabilities?.trading) can.push(`trading${needsKey}`)
  if (p.capabilities?.query) can.push('query (SQL)')
  if (p.capabilities?.vector) can.push('vector search')
  // A spreadsheet venue (Google Sheets) — tabular like SQL, but addressed by
  // file/tab/range because it has no query language.
  if (p.capabilities?.sheet) can.push('spreadsheet (ctx.data.sheet)')
  if (p.capabilities?.calendar) can.push('calendar (ctx.data.calendar)')
  if (p.capabilities?.mail) can.push('mail (ctx.data.mail)')
  if (p.capabilities?.chat) can.push('chat (ctx.data.chats)')
  if (p.capabilities?.social) can.push('social feed')
  if (p.capabilities?.options) can.push('options chain')
  if (p.capabilities?.economy) can.push('economic series')
  if (p.capabilities?.rest) can.push('venue REST')
  if (p.capabilities?.send) can.push('venue writes (ctx.data.venueSend)')
  if (p.capabilities?.mcp) can.push('MCP tools (ctx.data.mcpCall)')
  // Keyless open-data service: no candles/SQL/feed, just a public URL to GET. The
  // description above carries the endpoint, so the card tells the model HOW.
  if (p.capabilities?.http) can.push('public HTTP (ctx.data.http)')
  // A user-configured "bring your own API" connection — read with
  // ctx.data.customApi(), against THIS connection's own base URL.
  if (p.capabilities?.customApi) can.push('custom API (ctx.data.customApi)')
  // A scraping service (Firecrawl) — read with ctx.data.scrape(); its own
  // service fetches the target page, not ctx.data.http().
  if (p.capabilities?.scrape) can.push('scrape (ctx.data.scrape)')
  lines.push(`can: ${can.join(', ')}`)
  const meta: string[] = []
  if (p.requiresKey === false) meta.push('market data keyless')
  if (p.environments?.length) meta.push(`environments: ${p.environments.join('/')}`)
  if (p.multiAccount) meta.push('multi-account')
  if (meta.length) lines.push(meta.join(' · '))
  return lines.join('\n')
}

/** Section separator shared by every assembled prompt. */
const PROMPT_SEP = '\n\n---\n\n'

/**
 * Capability cards + authoritative venue notes.
 *
 * Extracted so the chat turn and one-shot generation build this identically, and — the
 * reason it is its own function — so the chat turn can put it in a SEPARATE, cacheable
 * content block from the parts that change every turn. See buildChatTurnParts.
 */
function providerContext(providers?: GenProvider[]): string[] {
  if (!providers?.length) return []
  const parts = [
    'Data providers available to this user. Target one via the `provider` field on every ctx.data ' +
      "call; write symbols in that venue's own format, use its interval strings, and only call " +
      'account/order/closePosition on a venue whose card lists that capability:\n\n' +
      providers.map(formatProviderCard).join('\n\n')
  ]
  // Authoritative per-venue API notes for connected venues, so generated code
  // targets the right endpoints/symbol formats. Kept short upstream (loadBrief).
  const briefs = providers.filter((p) => p.brief)
  if (briefs.length) {
    parts.push(
      'Connected venue notes (authoritative — follow these for exact symbols, intervals and capabilities):\n\n' +
        briefs.map((p) => `## ${p.id} (${p.name})\n${p.brief}`).join('\n\n')
    )
  }
  return parts
}

/** The reference-doc index (paths get_venue_doc will accept). Stable per connection set. */
function docIndexContext(docIndex?: { id: string; name: string; paths: string[] }[]): string[] {
  const withPaths = docIndex?.filter((d) => d.paths.length)
  if (!withPaths?.length) return []
  return [
    'Available reference docs. The brief notes above are summaries; when you need an exact ' +
      'endpoint path, parameter name, symbol format or response field, call the get_venue_doc ' +
      'tool with one of these EXACT paths to read the full reference before writing dependent ' +
      'code. Only these paths are valid:\n\n' +
      withPaths
        .map((d) => `## ${d.id} (${d.name})\n${d.paths.map((p) => `- ${p}`).join('\n')}`)
        .join('\n\n')
  ]
}

/**
 * Build the user message for a generation request. When iterating, the previous
 * code and prior prompts are included so the model refines rather than restarts.
 */
export function buildGenerationPrompt(opts: {
  prompt: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
  /** Deep reference doc paths per venue the model may pull via get_venue_doc. */
  docIndex?: { id: string; name: string; paths: string[] }[]
}): string {
  const parts: string[] = [...providerContext(opts.providers), ...docIndexContext(opts.docIndex)]
  if (opts.history?.length) {
    parts.push(
      'Earlier prompts for this widget (most recent last):\n' +
        opts.history.map((h, i) => `${i + 1}. ${h.prompt}`).join('\n')
    )
  }
  if (opts.previousCode) {
    parts.push(
      'Here is the current widget code. Modify it to satisfy the new request; keep what still works:\n\n' +
        opts.previousCode
    )
  }
  parts.push(`New request:\n${opts.prompt}`)
  return parts.join('\n\n---\n\n')
}

/** A one-line, salient summary of which venues the user has CONNECTED, so the chat
 *  agent leads with them and asks which to use when several fit. The capability
 *  cards already mark each venue connected/not, but calling it out up front makes
 *  the agent reliably connection-aware. */
export function connectedSummary(providers?: GenProvider[]): string {
  const all = providers ?? []
  const connected = all.filter((p) => p.connected)
  if (!connected.length) {
    return 'The user has no data connections connected yet. If the widget needs live market or account data, briefly suggest connecting one — but you can still build with public/keyless venues or clearly-labelled demo data.'
  }
  const label = (p: GenProvider) => (p.name && p.name !== p.id ? `${p.id} (${p.name})` : p.id)
  // A payload built before `credentialed` existed carries no key information at all,
  // so bucketing it would silently drop every venue out of the keyed list. Fall back
  // to the single undifferentiated line instead.
  if (!all.some((p) => p.credentialed !== undefined)) {
    return `Connected data connections (prefer these; ask which to use when several fit): ${connected.map(label).join(', ')}.`
  }
  // Split the two senses of "connected" so the agent advises accurately: it can offer
  // to build the account/orders half only where a key actually exists, and elsewhere
  // say plainly that connecting one is what would unlock it.
  const keyed = connected.filter((p) => p.credentialed)
  const keyless = connected.filter((p) => !p.credentialed)
  const parts: string[] = []
  if (keyed.length) {
    parts.push(
      `Connections the user has a key stored for (full access, including account/orders where the card lists them): ${keyed.map(label).join(', ')}.`
    )
  }
  if (keyless.length) {
    parts.push(
      `Keyless venues — public market data works with no key, but account and order calls WILL fail until the user connects one: ${keyless.map(label).join(', ')}.`
    )
  }
  parts.push('Prefer these; ask which to use when several fit.')
  return parts.join(' ')
}

/** Build the current user turn for a chat request: the connected-connections
 *  summary + the same capability cards / briefs / reference-doc index / current
 *  code that one-shot generation gets, then the user's message. Only the LATEST
 *  turn carries this heavy context; earlier turns are replayed as plain text. */
export function buildChatTurn(opts: {
  text: string
  previousCode?: string
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  /** Venues the user PINNED to this conversation from the composer's connections
   *  picker. Their briefs and doc tree are already injected below; this says out
   *  loud that the choice was deliberate, so the agent builds against them instead
   *  of asking which venue to use. */
  pinned?: { id: string; name: string }[]
  /** What is currently WRONG with the running widget: lint findings from the last build
   *  plus runtime errors its sandbox reported. Lets the agent fix its own output — before
   *  this, both were computed/captured and then discarded, so the model never saw them and
   *  the user had to retype an error out of the Logs tab by hand. */
  knownIssues?: string[]
}): string {
  const { stable, volatile } = buildChatTurnParts(opts)
  return `${stable}${PROMPT_SEP}${volatile}`
}

/**
 * A chat turn split at its cacheability seam.
 *
 * `stable` holds the capability cards for every venue, the authoritative briefs, and the
 * reference-doc index — ~112KB of a ~131KB turn. `volatile` is rebuilt each time: what is
 * currently broken, the module as it stands, and what the user just asked for.
 *
 * "Stable" is a claim about these bytes NOT VARYING WITH THE REQUEST, and it only holds
 * if the caller feeds it a venue set chosen the same way each turn. The cards come from
 * the user's connections and hold still on their own; the briefs and doc index come from
 * whichever venues the caller passed, and the chat caller derives those from a relevance
 * match that would otherwise move every turn — see widenContextVenues in useWidgetChat,
 * which makes that set grow-only for exactly this reason. Pass a set that churns and this
 * function still splits the turn correctly, but the cache it exists to enable will miss.
 *
 * THE POINT IS THE SEAM. These used to be one concatenated string with the loop's only
 * message breakpoint at the very end of it, so the whole turn was a single cache entry
 * keyed on bytes that change every turn — it could never be read back. Measured against
 * the real API, that shape re-wrote the entire block on every turn and read none of it,
 * which is WORSE than not caching at all: a cache write bills at 1.25x input, so the
 * heavy half of every turn cost 125% of list price to produce an entry nothing would
 * ever hit. Splitting the two and giving `stable` its own breakpoint turns that half
 * into a cache READ at ~0.1x.
 */
export interface ChatTurnParts {
  /** Cacheable prefix — identical turn to turn while connections and pins hold. */
  stable: string
  /** Rebuilt every turn; must come AFTER the breakpoint, never before it. */
  volatile: string
}

/** Above this, the prompt carries a file MAP and the model reads what it needs; below it,
 *  every file is inlined. Most widgets sit well under it, and for those nothing about the
 *  turn changes — no extra round-trips, no behaviour to regress. ~8k tokens: one round spent
 *  fetching files re-sends the whole prefix and makes the user wait, so inlining is cheaper
 *  well past the size of a small widget. */
export const AUTO_INLINE_CHARS = 32_000

/**
 * How the widget's source reaches the model.
 *
 * Replaces "here is the entire module", which is what made an edit cost the size of the
 * program. Small widgets are still inlined whole (cheaper than making the model fetch what
 * would have fit anyway); past the threshold the model gets an index and pulls files on
 * demand with read_file.
 *
 * Lives in the VOLATILE half, exactly where previousCode sat — after the cache breakpoint,
 * so the ~112KB stable prefix is untouched by any of this.
 */
function repoSection(files: readonly WidgetFile[]): string {
  const total = files.reduce((n, f) => n + f.code.length, 0)
  if (files.length === 1 && total <= AUTO_INLINE_CHARS) {
    return 'Here is the current widget code. Modify it to satisfy the new request; keep what still works:\n\n'
      + files[0]!.code
  }
  if (total <= AUTO_INLINE_CHARS) {
    const bodies = files.map((f) => `── ${f.path} ──\n${f.code}`).join('\n\n')
    return `This widget has ${files.length} files (entry ${ENTRY_PATH}), all of them below in full and current: edit them directly, `
      + 'without read_file. Modify what the request needs and keep what still works. Use edit_file for small changes and '
      + `write_file for a new module.\n\n${bodies}`
  }
  return `This widget is a repo of ${files.length} files. Read what you need with read_file — every file you need, in ONE message of parallel calls — then change it with `
    + 'edit_file — never rewrite a file you have not read, and never re-send a whole module you only need to '
    + `patch. Create new modules with write_file when that keeps ${ENTRY_PATH} readable.\n\n${repoMap(files)}`
}

export function buildChatTurnParts(opts: {
  text: string
  previousCode?: string
  /** The widget's file tree, when it has one. Supersedes `previousCode`, which stays for
   *  the single-file widgets that are still the norm. */
  previousFiles?: WidgetFile[]
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  pinned?: { id: string; name: string }[]
  knownIssues?: string[]
  /** Files the user @-mentioned in the composer: inlined in full (volatile half) even when
   *  the tree is past AUTO_INLINE_CHARS and would otherwise reach the model as a map. */
  mentionedFiles?: string[]
  /** Plan mode: the turn plans and changes nothing (the loop refuses the write tools; this
   *  tells the model what to produce instead). Volatile, so the cached prefix is untouched. */
  plan?: boolean
  /** The request is the user's QUEUE, sent as one turn to be worked in parallel: how many
   *  numbered requests `text` holds (see queuedBatchAddendum). Volatile, like `plan`. */
  batch?: number
}): ChatTurnParts {
  const stable = [connectedSummary(opts.providers)]
  if (opts.pinned?.length) stable.push(pinnedSummary(opts.pinned))
  stable.push(...providerContext(opts.providers), ...docIndexContext(opts.docIndex))

  // Known issues moved from the top of the turn to here — still ahead of the user's
  // message (the agent reads the diagnosis before the request, which is what that
  // placement was for), but no longer wedged between two stable sections where it
  // would break the prefix every time a lint finding or runtime error changed.
  const volatile: string[] = []
  if (opts.knownIssues?.length) volatile.push(knownIssuesSummary(opts.knownIssues))
  const files = opts.previousFiles?.length
    ? opts.previousFiles
    : (opts.previousCode ? [{ path: ENTRY_PATH, code: opts.previousCode }] : [])
  const mentioned = mentionedFilesSection(files, opts.mentionedFiles)
  if (mentioned) volatile.push(mentioned)
  if (files.length) volatile.push(repoSection(files))
  volatile.push(`New request:\n${opts.text}`)
  if (opts.plan) volatile.push(PLAN_MODE_ADDENDUM)
  if (opts.batch && opts.batch > 1) volatile.push(queuedBatchAddendum(opts.batch))

  return { stable: stable.join(PROMPT_SEP), volatile: volatile.join(PROMPT_SEP) }
}

/** Characters of @-mentioned files inlined in one turn. */
export const MENTION_INLINE_CHARS = 40_000

/** The quick reply that approves a plan: choosing it leaves plan mode, so the build can write. */
export const PLAN_BUILD_OPTION = 'Build it'

/** The per-turn instruction of plan mode — sent after the request, never in the system prompt. */
export const PLAN_MODE_ADDENDUM =
  'PLAN MODE for this turn: do not write, edit, delete or move files and do not declare an API — plan only. '
  + 'You may research first (search_public_apis, get_venue_doc, probe_url, run_agent research). Then call '
  + 'set_todos with the build steps and reply with an approach of at most 120 words naming the data source '
  + '(venue or endpoint, and whether it is verified), the files you will create or change, and the risks. '
  + `End with exactly this line: Options: ${PLAN_BUILD_OPTION} · Adjust`

/**
 * A queue sent IN PARALLEL: the prompts the user typed while the builder was busy, as one
 * turn. The builder decides what can run at once — independent requests go to their own
 * agents in one run_agents call, while requests that touch the same files or build on
 * another's result stay together, in the order the user typed them.
 */
export function queuedBatchAddendum(count: number): string {
  return `QUEUED REQUESTS: the request above is ${count} numbered requests the user queued while you were busy, `
    + 'sent together so they are worked IN PARALLEL. Do every one of them in this turn. First sort them: requests '
    + 'that change different parts of the widget are independent — start them at the same time with ONE run_agents '
    + 'call (one build agent per request, or per module of a large one, each owning files no other agent owns). '
    + 'Requests that touch the same files, or need another request\'s result, go to the same agent or run after it, '
    + 'in the order listed. Then wire everything together and check it works. End your reply with one short line '
    + 'per request number saying what changed.'
}

/**
 * The files the user pointed at with @-mentions, in full, ahead of the repo section —
 * so they read as the primary material. When the whole tree is inlined anyway (small
 * widget) this is one line, not a second copy of the files.
 */
function mentionedFilesSection(files: readonly WidgetFile[], mentioned: readonly string[] | undefined): string | null {
  if (!mentioned?.length || !files.length) return null
  const byPath = new Map(files.map((f) => [f.path, f]))
  const picked = [...new Set(mentioned)].map((p) => byPath.get(p)).filter((f): f is WidgetFile => !!f)
  if (!picked.length) return null
  const total = files.reduce((n, f) => n + f.code.length, 0)
  if (total <= AUTO_INLINE_CHARS) {
    return `Files the user pointed at: ${picked.map((f) => f.path).join(', ')} (inlined below).`
  }
  const parts: string[] = []
  let budget = MENTION_INLINE_CHARS
  for (const f of picked) {
    const lines = f.code.split('\n')
    if (f.code.length <= budget) {
      parts.push(`── ${f.path} (${lines.length} lines) ──\n${f.code}`)
      budget -= f.code.length
      continue
    }
    // Cut on a line boundary and say where to resume.
    let kept = 0
    let chars = 0
    while (kept < lines.length && chars + lines[kept]!.length + 1 <= budget) { chars += lines[kept]!.length + 1; kept++ }
    parts.push(`── ${f.path} (${lines.length} lines) ──\n${lines.slice(0, kept).join('\n')}\n…(truncated at line ${kept} — read_file ${f.path} offset ${kept} for the rest)`)
    budget = 0
    if (budget <= 0) break
  }
  return 'Files the user pointed at (full contents — work from these; read other files with read_file only if you need them):\n\n'
    + parts.join('\n\n')
}

/**
 * The "here is what is broken right now" block for a chat turn.
 *
 * Placed BEFORE the user's message so the agent reads the diagnosis first, and worded so a
 * healthy request is not derailed: these are facts about the current code, not instructions
 * to stop what the user asked for.
 */
export function knownIssuesSummary(issues: string[]): string {
  const list = issues.map((i) => `- ${i}`).join('\n')
  return (
    'The widget currently running has these problems, detected by a static check of its code, '
    + 'by errors its sandbox reported at runtime and by its backend\'s recent runs:\n'
    + `${list}\n`
    + 'If the user\'s message is about something being broken, or if you are about to rewrite '
    + 'this code anyway, FIX these as part of your change. Do not mention them if they are '
    + 'already resolved by what you write.'
  )
}

/** The "the user picked these connections" line for a chat turn. */
export function pinnedSummary(pinned: { id: string; name: string }[]): string {
  const list = pinned.map((p) => (p.name && p.name !== p.id ? `${p.id} (${p.name})` : p.id)).join(', ')
  return (
    `The user attached these connections to this conversation: ${list}. Build against them ` +
    'unless the request clearly needs something else — their notes and reference docs are ' +
    "below; read the references before writing code that depends on a venue's exact " +
    'endpoints, symbols or fields.'
  )
}

export { attachmentSummary, parseAssistantOptions } from './widgetChatHelpers'

/**
 * Static safety check on generated widget code, for a verify-then-repair turn.
 * Flags `provider: '<id>'` references whose venue has NO adapter — hallucinated
 * ids, typos, or coming-soon venues the host cannot serve — which silently break
 * the widget. Returns human-readable issues (empty when clean, the common case,
 * so it usually costs nothing).
 *
 * A known but NOT-connected provider is deliberately NOT flagged: the contract
 * lets a widget reference one and show a "Connect <provider>" message, so that is
 * valid, not a bug. `providers` is the same capability-card list sent to the
 * model; with none supplied the lint is a no-op.
 */
/** True when `name` is exported in any module form (function/const/let/var or a
 *  named `export { … }` list). Used to verify the required entry-point export. */
export function hasNamedExport(code: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    new RegExp(`export\\s+(?:async\\s+)?function\\s+${n}\\b`).test(code) ||
    new RegExp(`export\\s+(?:const|let|var)\\s+${n}\\b`).test(code) ||
    new RegExp(`export\\s*\\{[^}]*\\b${n}\\b[^}]*\\}`).test(code)
  )
}

/** A widget that paints its own white/black page or brings a private hex palette while
 *  never touching the theme (no var(--nexow-*), no ctx.theme) — the "ugly, off-theme
 *  widget" shape. ponytail: regex heuristic; move to a computed-style check in
 *  renderValidation if it misfires. */
export function detectUnthemedStyling(code: string): boolean {
  if (/--nexow-|ctx\.theme|\.theme\.colors/.test(code)) return false
  if (/background(?:-color)?\s*[:=]\s*['"]?\s*(?:#fff(?:fff)?|white|#000(?:000)?|black)\b/i.test(code)) return true
  const hexes = new Set((code.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) ?? []).map((h) => h.toLowerCase()))
  return hexes.size >= 6
}

export function lintWidgetCode(code: string, providers?: GenProvider[], files?: readonly WidgetFile[]): string[] {
  const issues: string[] = []
  // The tree this lint covers. Everything below reads `scanned` (every .js file joined)
  // rather than the entry alone: a `fetch()` hidden in lib/net.js is exactly as broken as
  // one in index.js, and a lint that only ever saw the entry told the model its widget was
  // clean while the sandbox blocked it at runtime. Only the two ENTRY-specific checks —
  // the render export and the link graph — keep their own inputs.
  const tree = files?.length ? files : null
  const scanned = tree ? scannableCode({ files: [...tree] }) : code
  // Cross-file imports. The sandbox has NO resolver — every file becomes its own data: URL
  // and relative specifiers are rewritten against an import map — so an unresolvable import
  // is a hard boot failure, not a warning. Checked for a ONE-file tree too: an entry that
  // imports './lib/x.js' before that module has been written is precisely the state the
  // "there is no lib/x.js in this widget" report comes from, and skipping the check there
  // let the one case that produces the error ship unflagged.
  if (tree) {
    const linked = linkWidgetFiles(tree)
    if (!linked.ok) issues.push(linked.error)
    // Files that resolve but whose NAMES do not line up fail just as hard, at load or on use.
    issues.push(...lintModuleBindings(tree))
  }
  // The most common hard-fail the provider-only lint missed: code with no render
  // entry point. The sandbox throws "no render() export" at runtime; catch it here
  // so the single repair turn can fix it before the widget ever mounts (#38).
  // Deliberately the ENTRY only — a render() in a helper file is not an entry point.
  if (code.trim() && !hasNamedExport(code, 'render')) {
    issues.push(
      'The widget has no `render` export. It must `export async function render(ctx) { … }` (or `export const render = (ctx) => { … }`).'
    )
  }
  // Parsed per FILE, not over the join: a syntax error has to be attributed to the module
  // that carries it (the model has to know which file to reopen), and concatenating two
  // modules can also invent an error that neither of them has.
  for (const f of tree ?? [{ path: ENTRY_PATH, code }]) {
    if (!f.path.endsWith('.js') || !f.code.trim()) continue
    const err = moduleSyntaxError(f.code)
    if (!err) continue
    issues.push(
      tree && tree.length > 1
        ? `${f.path} is not valid JavaScript and fails to parse: ${err}.`
        : `The widget code is not valid JavaScript and fails to parse: ${err}.`
    )
  }
  // Direct network calls to a THIRD-PARTY host cannot work: the sandbox's connect-src
  // allows only the app's own origin and the module CDNs, so fetch / XHR / WebSocket /
  // EventSource / sendBeacon against anywhere else fail at runtime. This was the single
  // most damaging silent failure in generated widgets — the model reached for fetch()
  // (nothing told it not to), the widget rendered blank or spun forever, and the linter
  // did not notice even though the exact detection regex already existed in
  // app/connections/scanWidgetCode.ts for the connections popover.
  for (const api of detectDirectNetworkCalls(scanned)) {
    issues.push(
      `The code calls ${api} against an external host, which cannot work: the widget sandbox may only fetch from this app's own `
      + 'origin (ctx.image/ctx.video/ctx.map URLs) or a module CDN — every other host is blocked. '
      + 'Replace it with whichever of these matches what you were fetching: ctx.data.history / subscribe / query / feed for a '
      + 'connected venue; ctx.data.http({ url }) for any other public keyless API; ctx.image(url) for an external image src; '
      + 'ctx.video(url) for an external video src; ctx.audio(url) for an external sound; ctx.data.asset(url) for a binary file '
      + '(a .glb model, wasm, a font) which returns a blob: URL for the loader; or, if this was a map tile request, hand '
      + 'ctx.map.tileUrl() straight to L.tileLayer() instead of fetching it.'
    )
  }
  // Same class of silent failure as the network-primitive check above, for images:
  // the model reaches for a plain <img src="https://..."> (nothing told it not
  // to), the sandbox's img-src allowlist blocks it, and the image just renders
  // broken with no console error to notice.
  if (detectRawExternalImageSrc(scanned)) {
    issues.push(
      'The code assigns an external image URL directly to a `src` (e.g. `<img src="https://...">` or `el.src = \'https://...\'`), '
      + 'which cannot work: the sandbox\'s img-src CSP only allows a short list of module-CDN hosts. '
      + 'Wrap the URL with ctx.image(url) instead, e.g. `<img src="${ctx.image(theUrl)}">` or `el.src = ctx.image(theUrl)`.'
    )
  }
  // Same class of silent failure, for video: the model reaches for a plain
  // <video src="https://..."> (nothing told it not to), the sandbox's media-src
  // allowlist blocks it, and the video never plays with no console error to notice.
  if (detectRawExternalVideoSrc(scanned)) {
    issues.push(
      'The code assigns an external media URL directly to a `<video>`/`<audio>`/`<source>` `src` (or a `videoEl.src = \'https://...\'` assignment), '
      + 'which cannot work: the sandbox\'s media-src CSP only allows a short list of module-CDN hosts. '
      + 'Wrap the URL with ctx.video(url) for video, or ctx.audio(url) for sound, e.g. `<video src="${ctx.video(theUrl)}">` or `audioEl.src = ctx.audio(theUrl)`.'
    )
  }
  // The map-specific case of the "library fetches on your behalf" trap: a raw
  // http(s) literal handed to L.tileLayer() or registerMap(name, url) instead of
  // ctx.map.tileUrl() / a pre-fetched GeoJSON. This shipped a real blank-map bug —
  // Leaflet mounts and pans fine, but the tile <img> requests are silently
  // CSP-blocked, with nothing in the console pointing at why.
  if (detectHardcodedMapAssetUrl(scanned)) {
    issues.push(
      'The code hands a hard-coded http(s) URL straight to L.tileLayer(...) or registerMap(name, url), which cannot work: the '
      + "sandbox's img-src CSP has no allowance for third-party tile/asset hosts, so every tile or GeoJSON request is silently "
      + 'blocked and the map renders blank/grey. For tiles, pass ctx.map.tileUrl() instead: '
      + '`L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution })`. For a registerMap() GeoJSON asset, fetch it '
      + "yourself first with ctx.data.http({ url }) and pass the already-parsed object as registerMap's second argument, never a URL string."
    )
  }
  // A vector map library pointed at a THIRD-PARTY style/tile host. The library itself
  // works now (connect-src allows the app's own origin), but a foreign style URL is
  // still blocked and still renders a permanently blank map.
  if (detectVectorMapLibraryUsage(scanned)) {
    issues.push(
      'The code points a MapLibre/Mapbox GL map at a third-party style or tile host (e.g. `mapbox://styles/...`, '
      + 'api.maptiler.com, demotiles.maplibre.org). That cannot work: the widget sandbox may only fetch from this app\'s own '
      + 'origin, so the style JSON and every vector tile are blocked and the map renders blank. Either build the style inline '
      + "against ctx.map.tileUrl() as a raster source (`{ version: 8, sources: { base: { type: 'raster', tiles: "
      + "[ctx.map.tileUrl()], tileSize: 256 } }, layers: [{ id: 'base', type: 'raster', source: 'base' }] }`), or use Leaflet "
      + "(`await import('https://esm.sh/leaflet@1.9.4')`) with ctx.map.tileUrl()."
    )
  }
  // The workaround a model invents when it knows ctx.image() bypasses img-src but has
  // not connected that ctx.map.tileUrl() exists. Shipped in a real build and produced
  // exactly the blank map it was invented to avoid.
  if (detectTileTemplateThroughImageProxy(scanned)) {
    issues.push(
      'The code wraps a tile URL template in ctx.image() (e.g. `ctx.image(\'https://.../{z}/{x}/{y}.png\')`), which cannot work: '
      + 'ctx.image() percent-encodes its argument immediately, so the literal `{z}`/`{x}`/`{y}` tokens are baked into the proxy '
      + 'URL before Leaflet can substitute them, and every tile request fails. Map tiles have their own capability — pass '
      + '`ctx.map.tileUrl()` straight to L.tileLayer() and do not wrap it in anything.'
    )
  }
  // `html` imported from preact/react instead of htm. The module never loads at all —
  // "does not provide an export named 'html'" — so the widget is a blank tile, and the
  // mistake is easy to make because htm's whole purpose is to be used WITH preact.
  if (detectHtmlImportedFromPreact(scanned)) {
    issues.push(
      'The code imports `html` from preact/react, which does not export it — the module fails to load with '
      + '"does not provide an export named \'html\'" and the widget renders nothing. `html` is htm\'s tagged template: '
      + "import it from htm bound to preact instead — `import { html } from 'https://esm.sh/htm/preact'` alongside "
      + "`import { render } from 'https://esm.sh/preact'` — or drop the JSX-alike entirely and build the DOM directly."
    )
  }
  // Browser storage throws in the sandbox, and the model's try/catch turns that into data
  // that silently vanishes on the next load while every boot check passes.
  const storage = detectBrowserStorage(scanned)
  if (storage.length) {
    issues.push(
      `The code uses ${storage.join(' / ')}, which cannot work here: the widget runs in a sandboxed frame with no storage of its own, `
      + 'so every access throws a SecurityError, and inside a try/catch whatever it saves is silently gone on the next load. Remove it. '
      + 'Save what the user creates with ctx.store (`await ctx.store.put(key, value)`, `await ctx.store.get(key)`, `await ctx.store.list()`), '
      + "small UI selections with ctx.setState, a game's scores with ctx.scores, and data other people share with ctx.room or ctx.db."
    )
  }

  // A web font pulled from fonts.googleapis.com — the reflex of every front-end
  // developer, and the one thing about typography the sandbox cannot allow: style-src
  // permits the module CDNs and fonts.gstatic.com (the font FILES), never the
  // stylesheet host. The widget renders fine but logs a CSP violation as an ERROR,
  // which is a failing verdict at publish/smoke time for a purely cosmetic line.
  if (detectBlockedStylesheetHost(scanned)) {
    issues.push(
      'The code loads a stylesheet from a host the sandbox blocks (e.g. `fonts.googleapis.com`, or any `<link rel="stylesheet">` '
      + "outside the module CDNs): style-src allows only esm.sh / cdn.jsdelivr.net / unpkg.com / cdn.skypack.dev / ga.jspm.io / "
      + 'esm.run / fonts.gstatic.com, so the request is refused and reported as a widget error. For type, use the system font '
      + "stack in your own CSS (`font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`) — it needs no network "
      + "and matches the app. A library's own stylesheet is fine as long as it comes from the CDN you imported the library from "
      + "(e.g. `https://esm.sh/leaflet@1.9.4/dist/leaflet.css`)."
    )
  }
  // Leaflet without its stylesheet: mounts, pans and zooms perfectly while rendering
  // a blank box, because that stylesheet is what positions the tile layer. Cost a full
  // billed repair round in a real build, misdiagnosed as a tile problem.
  if (detectLeafletWithoutStylesheet(scanned)) {
    issues.push(
      'The code builds a Leaflet map but never loads leaflet.css. There is no bundler here to pull it in, and without it the '
      + 'map renders as a BLANK BOX even though it mounts, pans and zooms correctly — the stylesheet is what positions the tile '
      + "layer. Add it before creating the map: `const link = document.createElement('link'); link.rel = 'stylesheet'; "
      + "link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(link);` (and the matching "
      + 'MarkerCluster stylesheets if you use leaflet.markercluster).'
    )
  }
  if (detectUnthemedStyling(scanned)) {
    issues.push(
      'The widget hard-codes its colours (a white/black page background or a private hex palette) and never reads the theme, '
      + "so it clashes with the user's light/dark theme and accent. Style DOM with the frame's CSS variables — var(--nexow-text), "
      + 'var(--nexow-muted), var(--nexow-accent), var(--nexow-surface), var(--nexow-border), var(--nexow-up), var(--nexow-down) — '
      + 'leave the page background transparent (the widget card is the surface), and pass ctx.theme.colors to canvas/chart libraries.'
    )
  }
  if (providers?.length) {
    const known = new Set(providers.map((p) => p.id.toLowerCase()))
    const referenced = new Set<string>()
    for (const m of scanned.matchAll(/provider\s*:\s*['"`]([\w-]+)['"`]/g)) {
      referenced.add(m[1]!.toLowerCase())
    }
    const unknown = [...referenced].filter((id) => !known.has(id))
    if (unknown.length) {
      const available = providers.map((p) => p.id).join(', ')
      for (const id of unknown) {
        issues.push(`Code targets provider '${id}', which has no adapter. Use only an available provider: ${available}.`)
      }
    }
  }
  return issues
}

/**
 * THE VERIFIER'S CHECK — what every executor hands `runWidgetToolLoop({ verify: { lint } })`.
 *
 * One definition, four call sites (the BYOK client loop, the generate route, the
 * widgets:build sweep and the live codegen test), because a verifier that checks different
 * things depending on who is paying for the turn is not a verifier. It is the code lint
 * PLUS the documentation lint:
 *
 * - `lintWidgetCode` findings are BROKENNESS (no render export, a blocked fetch, a dangling
 *   import). They also ride into the chat message as red "issues" chips.
 * - `lintWidgetDocs` findings are a missing or stub README, or markdown filed outside
 *   `docs/`. They are deliberately NOT in lintWidgetCode: an undocumented widget still
 *   works, and marking the build red for it would put a documentation gap on the same
 *   footing as a widget that renders nothing. Here, though, they buy exactly what they are
 *   worth — the one automatic in-turn repair round the verifier already spends, while the
 *   build's context is hot and the fix costs one edit_file.
 * - `lintWidgetPerformance` findings are the PERFORMANCE CONTRACT (paint before awaiting, no
 *   sub-250ms timers). Same footing as the docs lint: a slow widget still works, so it is
 *   a repair-round finding, not a red build.
 */
export function buildVerifierLint(
  providers?: GenProvider[]
): (code: string, files?: WidgetFile[]) => string[] {
  return (code, files) => {
    // A Set: both code lints parse every file, so a syntax error would otherwise read twice.
    const issues = [...new Set([
      ...lintWidgetCode(code, providers, files),
      ...lintWidgetDocs(files),
      ...lintWidgetPerformance(code, files),
      // The backend half (app.json + backend/*) has its own ruleset; an ordinary widget
      // yields nothing here, so the three executors gain it with no per-executor edit.
      ...lintWidgetBackend(files ?? [], { syntaxError: moduleSyntaxError })
    ])]
    // Every string returned here buys a repair round, and a warning is not worth one
    // on its own: it rides along only when a round is being spent anyway.
    return issues.length ? [...issues, ...lintWidgetBackendWarnings(files ?? [])] : issues
  }
}

/**
 * Compose the user prompt for a single repair turn: list the concrete problems
 * found in the generated code and restate the original request, so the model
 * fixes exactly those without restarting from scratch.
 */
export function buildRepairPrompt(originalPrompt: string, issues: string[]): string {
  return (
    'The widget you just produced has problems that must be fixed:\n' +
    issues.map((i) => `- ${i}`).join('\n') +
    '\n\nFix ONLY these problems; keep everything else that already works. ' +
    `Re-satisfy the original request: ${originalPrompt}`
  )
}
