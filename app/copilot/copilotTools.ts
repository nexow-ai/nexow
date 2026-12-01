// The Copilot tool surface: the Anthropic server tools (web_search), the client
// tool definitions the model can call, and a dependency-injected executor that maps
// each call onto the app's REAL capabilities (connections, widgets, trading).
//
// Everything the model can DO flows through here. The executor takes its app deps by
// injection (not by importing the composables) so this module stays pure and the
// executor can be unit-tested with fakes — in particular that place_order /
// close_position NEVER execute without the order-confirmation dialog approving.
//
// Result convention: every tool returns { content, isError?, meta? }. `content` is
// the compact, model-facing text (capped so results don't blow the token budget);
// `meta` is structured data the timeline card can render.

import type { MarketProvider, ProviderConnection } from '~/connections'
import { assertCredentialsAvailable } from '~/connections/credentials'
import type {
  CalendarEventInput,
  CalendarListParams,
  ClosePositionParams,
  DataParams,
  DbSearchParams,
  MailListParams,
  OrderParams,
  QueryParams,
  SheetParams,
  SocialFeedParams
} from '~/connections/contract'
import type { ToolDef, ToolExecutor, ToolResult, ServerToolSpec } from './copilotAgentLoop'
import type { CopilotToolProgress } from './copilotTypes'
import { formatWidgetReadout, type WidgetReadoutVersion } from './widgetReadout'
import { CREW_LANE_TOOL_NAMES } from './copilotContract'
import { MAX_CREW } from '~/crew/crewTypes'
import { copilotAppToolDefs, makeAppToolExecutor, type CopilotAppDeps } from './copilotAppTools'
import { isAppTool, resolveScreen, screenPath } from './appActions'
import { nexowModels } from '~/ai/models'

// ───────────────────────────── server tools ──────────────────────────────

/** Anthropic's native web search (runs server-side; bills to the user's key).
 *
 *  `allowed_callers: ['direct']` is REQUIRED, not cosmetic: from `_20260209` the
 *  default is `['code_execution_20260120']` — the tool runs inside Anthropic's own
 *  code-execution container (dynamic filtering). Models without programmatic tool
 *  calling (Haiku 4.5, and every pre-adaptive id) reject that with a hard 400 for the
 *  WHOLE request, so simply offering search broke those models. Direct invocation also
 *  keeps the request ZDR-eligible and avoids the `pause_turn` churn the filtering loop
 *  causes on long turns. */
export const COPILOT_SERVER_TOOLS: ServerToolSpec[] = [
  { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
]

// ───────────────────────────── client tools ──────────────────────────────

/** A capability card as produced by useConnections().providerInfo(). */
export interface CopilotProviderCard {
  id: string
  name: string
  connected: boolean
  description?: string
  /** `http` is a KEYLESS open-data service (weather, FX rates, geocoding…) the
   *  runtime reads over public HTTP — optional so existing card literals stay
   *  valid; every other flag is required. */
  capabilities: { data: boolean, account: boolean, trading: boolean, query: boolean, vector: boolean, social: boolean, options: boolean, economy: boolean, rest: boolean, http?: boolean }
  spec?: unknown
}

export interface CopilotWidgetInfo {
  id: string
  title: string
  kind?: string
  /** Canvas geometry as fractions (0..1) — absent for group members. */
  geom?: { fx: number, fy: number, fw: number, fh: number }
}

/** A dashboard screen as seen by the screen tools. */
export interface CopilotScreenInfo {
  id: string
  name: string
  active: boolean
  widgetCount: number
}

/** What link_widgets made — enough for the step card to say it in the user's language. */
export interface CopilotWireResult {
  id: string
  title: string
  sourceTitle: string
  targetTitle: string
  bidirectional: boolean
  /** The pair already had a wire: this call re-generated it rather than adding one. */
  updated: boolean
}

/** An inter-widget Link as seen by the link tools. */
export interface CopilotLinkInfo {
  id: string
  title: string
  sourceWidgetId: string
  targetWidgetId: string
  bidirectional: boolean
  enabled: boolean
  /** A link only routes events once its code is generated. */
  hasCode: boolean
}

/** Content-shaped size intents accepted by create_widget. */
export const WIDGET_SIZE_PRESETS = ['hero', 'wide', 'tall', 'card'] as const
export type CopilotSizePreset = (typeof WIDGET_SIZE_PRESETS)[number]

/** The order-confirmation request shape (matches useOrderConfirm.requestOrderConfirm). */
export interface OrderConfirmRequest {
  kind: 'order' | 'closePosition'
  venue: string
  account?: string
  symbol: string
  side?: 'buy' | 'sell' | 'long' | 'short'
  units?: number
  type?: 'market' | 'limit'
  price?: number
}

/** A Nexow message waiting on the user's yes (the server `messages` tool's send). */
export interface MessageConfirmRequest {
  kind: 'message'
  /** The recipient as the user knows them: "Ana (@ana)" or the group's title. */
  to: string
  /** The recipient is a group chat. */
  group?: boolean
  /** Exactly what will be sent. */
  text: string
}

/** Anything a server run can park on a human decision. */
export type CopilotConfirmRequest = OrderConfirmRequest | MessageConfirmRequest

/** How create_widget places and runs a build. */
export interface CreateWidgetOptions {
  /** Build on this screen instead of the active one — parallel builds must not land
   *  on a screen the user switched to mid-call. */
  screenId?: string
  /** Return once the shell exists and the build has STARTED; the build finishes on
   *  its own (durable widget_build_jobs in platform mode) and the user is told when it
   *  lands. Spoken turns and build_dashboard use this so a turn never blocks for
   *  minutes on a build. */
  background?: boolean
}

/** Everything the executor needs from the app, injected so this module imports no
 *  composables and stays testable. */
export interface CopilotToolDeps {
  providerInfo: () => CopilotProviderCard[]
  runtimeConnFor: (venueId: string, opts?: { connectionId?: string, account?: string }) => ProviderConnection | null
  providers: Record<string, MarketProvider>
  /** Venue ids the user has a connection for (drives capability auto-resolution). */
  connectedVenueIds: () => string[]
  /** Default market venue for a symbol shape (registry's defaultProviderFor). */
  defaultProviderFor: (symbol: string) => string
  listWidgets: () => CopilotWidgetInfo[]
  getWidgetState: (id: string) => Promise<unknown>
  /** The widget's stored record (its versions, the active one's code). Optional so a
   *  caller without the widget store still gets the state-only readout. */
  getWidgetRecord?: (id: string) => Promise<{ versions: WidgetReadoutVersion[], activeVersionId: string | null } | undefined>
  /** Generate a widget from a prompt and add it to the dashboard. `question` is set
   *  when the widget agent asked for clarification instead of building: the widget
   *  and its live conversation exist and must be kept — relay the question.
   *
   *  `options` are the answers the widget agent offered with its question — the
   *  timeline turns them into buttons, so the user answers with one tap instead of
   *  retyping a choice the app already knows.
   *
   *  `onShell` fires as soon as the (empty) widget box exists on the canvas, which is
   *  seconds before the code finishes streaming into it. That is what lets the Copilot
   *  timeline show the module being WRITTEN rather than a spinner and then a JSON blob. */
  createWidget: (
    prompt: string,
    title?: string,
    size?: CopilotSizePreset,
    onShell?: (shell: { id: string, title: string }) => void,
    opts?: CreateWidgetOptions
  ) => Promise<{ id: string, title: string, question?: string, options?: string[] }>
  /** Regenerate an existing widget from a refine prompt (previous code is kept as context). */
  refineWidget: (widgetId: string, prompt: string) => Promise<{ id: string, title: string }>
  /** Apply a declarative fractional layout to free widgets; returns how many moved.
   *  The host re-tiles the screen gaplessly around the request (see
   *  useDashboards.arrangeWidgets), so approximate fractions still land as a
   *  full-bleed composition. */
  arrangeWidgets: (items: { id: string, fx: number, fy: number, fw: number, fh: number }[]) => number
  /** Re-compose the active screen into a gapless, full-bleed layout. Called
   *  automatically after every build so a generated dashboard never has holes —
   *  except on a screen the user arranged by hand, which reports `skipped` and is
   *  left exactly as they left it. */
  tidyLayout: () => { moved: number, skipped: boolean }
  /** List existing inter-widget Links. */
  listLinks: () => Promise<CopilotLinkInfo[]>
  /** Create a Link between two widgets and generate its routing code. */
  linkWidgets: (
    sourceWidgetId: string,
    targetWidgetId: string,
    opts: { prompt: string, bidirectional?: boolean, title?: string }
  ) => Promise<CopilotWireResult>
  /** List the screens (dashboards) of the active workspace. */
  listScreens: () => CopilotScreenInfo[]
  /** Create a screen (optionally named) and make it active. */
  createScreen: (name?: string) => { id: string, name: string }
  /** Switch to a screen by id or (case-insensitive) name. */
  switchScreen: (idOrName: string) => { id: string, name: string }
  /** Host-side trade confirmation dialog — returns true only if the user approves. */
  requestOrderConfirm: (req: OrderConfirmRequest) => Promise<boolean>
  /** The `app` group (operate the app itself). Absent where the live app isn't
   *  reachable — the Agents test tab, crew lanes. */
  app?: CopilotAppDeps
  /** Generate an image / video on a Nexow model (credits) and store it; `model`
   *  omitted = the user's default. Absent where it can't run (no account). */
  generateMedia?: (req: GenerateMediaInput) => Promise<{ url: string, model: string, credits: number }>
}

export interface GenerateMediaInput {
  kind: 'image' | 'video'
  prompt: string
  model?: string
  aspectRatio?: string
  duration?: number
}

/** generate_media's input, validated (an unknown model falls back to the default). */
export function generateMediaInput(input: Record<string, unknown>): GenerateMediaInput {
  const kind = input.kind === 'video' ? 'video' : 'image'
  const prompt = String(input.prompt ?? '').trim()
  if (!prompt) throw new Error('generate_media needs a prompt')
  const model = typeof input.model === 'string' && nexowModels(kind).some((m) => m.id === input.model) ? input.model : undefined
  return {
    kind,
    prompt,
    ...(model ? { model } : {}),
    ...(typeof input.aspectRatio === 'string' ? { aspectRatio: input.aspectRatio } : {}),
    ...(typeof input.duration === 'number' ? { duration: input.duration } : {})
  }
}

/** The generate_media tool (widgets group): its result is a URL the model can place. */
export const GENERATE_MEDIA_TOOL: ToolDef = {
  name: 'generate_media',
  description: `Generate an image or a short video from a text prompt with an AI model, and get back its URL. Costs the user credits — a video far more than an image — so generate only when asked to. To show it on the canvas, add it with canvas_elements ({kind:"image"|"video", src: <url>}). Leave \`model\` out to use the user's default. Image models: ${nexowModels('image').map((m) => m.id).join(', ')}. Video models: ${nexowModels('video').map((m) => m.id).join(', ')}.`,
  input_schema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['image', 'video'] },
      prompt: { type: 'string', description: 'What to show — subject, style, composition, motion for a video.' },
      model: { type: 'string', description: 'A model id from the lists above; omit for the default.' },
      aspectRatio: { type: 'string', enum: ['1:1', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '16:9', '9:16', '21:9'] },
      duration: { type: 'integer', enum: [4, 6, 8], description: 'Video length in seconds (default 6).' }
    },
    required: ['kind', 'prompt']
  }
}

/** Whether client tool groups are wired for this session (each defaults on). */
export interface CopilotToolScope {
  /** Connection/data tools (SQL, market history, social, vector, account read). */
  connectors?: boolean
  /** Dashboard widget tools (list, read, create). */
  widgets?: boolean
  /** place_order / close_position — requires connectors. */
  trading?: boolean
  /** The `app` group (panels, workspaces, screens, people, messages, settings…).
   *  OPT-IN (=== true): a server run only offers it to a client that can answer the
   *  browser calls these tools need, and an old client never says so. */
  app?: boolean
  /** Nexow messages (DMs and group chats) carried out by the server itself, for a
   *  client without the app group (the mobile app's Kwami). OPT-IN (=== true), and
   *  never alongside `app`, whose `messages` tool does the same in the live app. */
  messages?: boolean
}

/** The server-side `messages` tool: the app group's surface minus `open`. */
export const SERVER_MESSAGES_TOOL: ToolDef = {
  name: 'messages',
  description: "Nexow messages — the user's direct messages and group chats inside Nexow. conversations = the inbox with the latest message of each; read = recent messages with one person or group; send = send a Nexow message (it always asks the user for a yes first, reading back the exact text and recipient, and sends nothing if they decline). Name the person by \"@username\" or name (their friends and conversations are searched), or a group by its title. This is how to message a friend: use it rather than WhatsApp or mail unless the user explicitly asks for those.",
  input_schema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['conversations', 'read', 'send'] },
      peer: { type: 'string', description: '"@username" or a name.' },
      group: { type: 'string', description: 'A group chat title (instead of peer).' },
      text: { type: 'string', description: 'send: the message, exactly as the user wants it.' },
      limit: { type: 'number' }
    },
    required: ['op']
  }
}

/** The client tool defs offered to the model. Groups can be toggled off in prefs. */
export function copilotClientTools(scope: CopilotToolScope = {}): ToolDef[] {
  const connectors = scope.connectors !== false
  const widgets = scope.widgets !== false
  const trading = scope.trading === true && connectors
  const app = scope.app === true

  const tools: ToolDef[] = []

  if (connectors) {
    tools.push(
      {
        name: 'list_connections',
        description: 'List the venues the user has connected and what each can do (market data, SQL, social feeds, vector search, broker account, trading). Call this when you are unsure which venue can serve a request.',
        input_schema: { type: 'object', properties: {} }
      },
      {
        name: 'query_database',
        description: 'Run a READ-ONLY SQL query (SELECT/WITH/SHOW/DESCRIBE) against a connected SQL database such as ClickHouse or Postgres. Use for aggregates, lookups, and schema questions.',
        input_schema: {
          type: 'object',
          properties: {
            sql: { type: 'string', description: 'The read-only SQL to run.' },
            venueId: { type: 'string', description: 'Which connected DB venue (e.g. "clickhouse"). Omit to use the only connected database.' },
            limit: { type: 'number', description: 'Max rows to return (host clamps to a safe maximum).' }
          },
          required: ['sql']
        }
      },
      {
        name: 'read_sheet',
        description: "Read a range of the user's own Google spreadsheet as a table, or list a file's tabs. A spreadsheet has no query language: address it by file + tab + A1 range. Omit `sheet` and `range` to read the first tab; pass `tabs: true` to list tab names instead of reading cells.",
        input_schema: {
          type: 'object',
          properties: {
            spreadsheet: { type: 'string', description: 'Spreadsheet id or its full docs.google.com URL. Omit to use the connection default.' },
            sheet: { type: 'string', description: 'Tab name, exactly as it appears in the spreadsheet.' },
            range: { type: 'string', description: "A1 range, e.g. 'A1:F200' or 'Sheet1!A1:F200'." },
            header: { type: 'boolean', description: 'First row holds column names (default true).' },
            tabs: { type: 'boolean', description: "List the file's tabs instead of reading a range." },
            venueId: { type: 'string', description: 'Which spreadsheet venue (e.g. "google_sheets"). Omit to use the only connected one.' },
            limit: { type: 'number', description: 'Max rows to return (host clamps to a safe maximum).' }
          },
          required: []
        }
      },
      {
        name: 'calendar',
        description: "The user's Google Calendar (primary). action 'list' returns events (pass `days` or an ISO `from`/`to`); 'busy' returns busy intervals for scheduling; 'create' / 'update' / 'delete' change the calendar and ALWAYS ask the user to confirm first — only use them when the user asked for that change. All-day events use YYYY-MM-DD dates (end EXCLUSIVE); timed events use ISO datetimes WITH a UTC offset. For update, send the full event (title, allDay, start, end) plus its `id` from a prior 'list'.",
        input_schema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'busy', 'create', 'update', 'delete'] },
            days: { type: 'number', description: 'list/busy: next N days from now (default 7, max 186).' },
            from: { type: 'string', description: 'list/busy: ISO start of the window.' },
            to: { type: 'string', description: 'list/busy: ISO end of the window.' },
            limit: { type: 'number', description: 'list: max events.' },
            id: { type: 'string', description: 'update/delete: the event id.' },
            title: { type: 'string', description: 'create/update: event title.' },
            allDay: { type: 'boolean', description: 'create/update: all-day event?' },
            start: { type: 'string', description: 'create/update: YYYY-MM-DD (all-day) or ISO datetime with offset.' },
            end: { type: 'string', description: 'create/update: same format; exclusive for all-day.' },
            description: { type: 'string', description: 'create/update: notes.' },
            location: { type: 'string', description: 'create/update: location.' }
          },
          required: ['action']
        }
      },
      {
        name: 'mail',
        description: "The user's Gmail. action 'list' returns thread summaries (the inbox, or a Gmail search via `q`, e.g. 'from:ana is:unread newer_than:7d'); 'read' returns a thread's messages as plain text (needs `id`); 'reply' sends a reply INSIDE an existing thread from the user's account and ALWAYS asks the user to confirm first — only reply when the user asked you to. You cannot start new conversations or choose recipients: a reply goes to the thread's sender. Mail is private; summarise rather than dumping it.",
        input_schema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'read', 'reply'] },
            q: { type: 'string', description: 'list: Gmail search query. Omit for the inbox.' },
            limit: { type: 'number', description: 'list: max threads (default 20, max 50).' },
            id: { type: 'string', description: 'read/reply: the thread id from a prior list.' },
            text: { type: 'string', description: 'reply: the full reply text, plain text.' },
            cc: { type: 'array', items: { type: 'string' }, description: 'reply: optional cc addresses.' }
          },
          required: ['action']
        }
      },
      {
        name: 'whatsapp',
        description: "The user's WhatsApp (linked by QR). action 'chats' lists chats, newest first (`q` filters by name or number); 'read' returns a chat's messages, oldest first (needs `chat`, an id from 'chats'); 'send' sends a text message into an EXISTING chat from the user's own number and ALWAYS asks the user to confirm first — only send when the user asked you to, with the text they want. You cannot message a new number. Chats are private; summarise rather than dumping them.",
        input_schema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['chats', 'read', 'send'] },
            q: { type: 'string', description: 'chats: filter by name or number.' },
            limit: { type: 'number', description: 'chats: max chats (default 30, max 100); read: max messages (default 50, max 200).' },
            chat: { type: 'string', description: 'read/send: the chat id from a prior chats call.' },
            before: { type: 'string', description: 'read: ISO datetime — only messages before it (page back).' },
            text: { type: 'string', description: 'send: the full message text, plain text.' }
          },
          required: ['action']
        }
      },
      {
        name: 'market_history',
        description: 'Fetch historical OHLC candles for a symbol from a connected market venue. Use for price history, ranges, and computing returns.',
        input_schema: {
          type: 'object',
          properties: {
            symbol: { type: 'string', description: "Instrument in the venue's format (e.g. 'EUR_USD', 'BTCUSDT')." },
            interval: { type: 'string', description: "Candle interval, e.g. '1m','5m','1h','4h','1d'." },
            limit: { type: 'number', description: 'Number of candles (most recent).' },
            venueId: { type: 'string', description: 'Which market venue. Omit to pick by symbol shape.' }
          },
          required: ['symbol']
        }
      },
      {
        name: 'social_feed',
        description: 'Read or search a social feed from a connected social venue (X/Twitter, YouTube, Telegram, Discord). Pass `channel` for a channel/handle feed or `query` for a keyword search (venues that support search).',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Which social venue (e.g. "twitter", "youtube", "telegram").' },
            channel: { type: 'string', description: 'Channel / handle / chat to read from.' },
            query: { type: 'string', description: 'Keyword search (X / YouTube).' },
            limit: { type: 'number', description: 'Max items.' }
          },
          required: []
        }
      },
      {
        name: 'vector_search',
        description: 'Search or browse a connected vector database (e.g. Qdrant). With no `vector`/`id`, lists collections or scrolls the given collection. Semantic text search needs a precomputed embedding vector.',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Which vector venue (e.g. "qdrant").' },
            collection: { type: 'string', description: 'Collection name. Omit to list collections.' },
            vector: { type: 'array', items: { type: 'number' }, description: 'Query embedding vector.' },
            id: { type: 'string', description: 'Search by an existing point id.' },
            limit: { type: 'number', description: 'Max results.' }
          },
          required: []
        }
      },
      {
        name: 'account_snapshot',
        description: "Read a connected broker's balance/NAV and open positions (READ-ONLY). Use to answer questions about the user's account.",
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Which broker venue (e.g. "oanda"). Omit to use the only connected broker.' },
            account: { type: 'string', description: 'A specific sub-account.' }
          },
          required: []
        }
      }
    )
  }

  if (widgets) {
    tools.push(
      GENERATE_MEDIA_TOOL,
      {
        name: 'list_widgets',
        description: 'List the widgets currently on the dashboard (id, title). Use to see what the user is looking at.',
        input_schema: { type: 'object', properties: {} }
      },
      {
        name: 'read_widget',
        description: "Read one widget: its title, the prompt it was built from, its runtime state (ctx.setState — often empty, since most widgets derive everything from live data) and its source code, every file, in chunks. A result whose source continues ends with the `offset` to pass to read the next chunk; the last chunk says the source has ended — stop there. Read further only when the rest matters for the question. Use to explain, review or debug a specific widget.",
        input_schema: {
          type: 'object',
          properties: {
            widgetId: { type: 'string', description: 'The widget id (from list_widgets).' },
            offset: { type: 'integer', minimum: 0, description: 'Where to resume reading the source: the offset a previous read_widget result gave. Omit for the first read.' }
          },
          required: ['widgetId']
        }
      },
      {
        name: 'create_widget',
        description: 'Generate a new widget from a natural-language description and add it to the ACTIVE screen. Use when the user asks to build, chart, or visualize something. The host re-composes the screen into a gapless full-bleed layout after every build, so never add filler widgets just to occupy space.',
        input_schema: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'What the widget should show/do — be specific about data, venue, and layout.' },
            title: { type: 'string', description: 'Optional widget title.' },
            background: { type: 'boolean', description: 'Return as soon as the build has started instead of waiting for it (the widget fills in when ready and the user is told). Use on spoken turns.' },
            size: {
              type: 'string',
              enum: [...WIDGET_SIZE_PRESETS],
              description: 'Content-shaped size: "hero" for boards/charts that carry the screen, "wide" for tables/timelines, "tall" for feeds/lists, "card" for KPIs/notes. Omit for the default.'
            }
          },
          required: ['prompt']
        }
      },
      {
        name: 'arrange_widgets',
        description: 'Compose the active screen: give each widget the place and the relative size it should have. Coordinates are fractions of the canvas (0..1) — x/y is the top-left corner, w/h the size — and express INTENT: the host re-tiles the screen edge to edge from your reading order and proportions, so the result is always gapless and never overlaps even if your numbers are approximate. Use it to say what is big, what is small, and what sits next to what.',
        input_schema: {
          type: 'object',
          properties: {
            layout: {
              type: 'array',
              description: 'One entry per widget. Order them the way they should read (top-left to bottom-right) and size them by importance; the host removes any leftover gaps for you.',
              items: {
                type: 'object',
                properties: {
                  widgetId: { type: 'string', description: 'The widget id (from list_widgets or create_widget).' },
                  x: { type: 'number', description: 'Left edge, fraction of canvas width (0..1).' },
                  y: { type: 'number', description: 'Top edge, fraction of canvas height (0..1).' },
                  w: { type: 'number', description: 'Width fraction (0..1).' },
                  h: { type: 'number', description: 'Height fraction (0..1).' }
                },
                required: ['widgetId', 'x', 'y', 'w', 'h']
              }
            }
          },
          required: ['layout']
        }
      },
      {
        name: 'refine_widget',
        description: "Modify an EXISTING widget by describing the change ('add an EMA 200', 'emit the symbol on row click', 'connect it to binance instead of sample data'). The generator sees the widget's current code and rewrites it. Use for fixes and upgrades instead of creating a duplicate widget.",
        input_schema: {
          type: 'object',
          properties: {
            widgetId: { type: 'string', description: 'The widget to change (from list_widgets).' },
            prompt: { type: 'string', description: 'The change to make, in natural language.' }
          },
          required: ['widgetId', 'prompt']
        }
      },
      {
        name: 'link_widgets',
        description: "Wire two widgets together so an interaction in one drives the other (e.g. clicking a row in a watchlist changes the chart's symbol). Generates the routing code and enables it immediately. Widgets emit/listen on standard topics ('symbol', 'timeframe', 'selection') — describe the behavior you want in `behavior`.",
        input_schema: {
          type: 'object',
          properties: {
            sourceWidgetId: { type: 'string', description: 'The widget whose events drive the other (from list_widgets or create_widget).' },
            targetWidgetId: { type: 'string', description: 'The widget that reacts.' },
            behavior: { type: 'string', description: 'What the link should do, e.g. "when the user clicks a symbol in the watchlist, set the chart symbol". Defaults to mirroring the standard symbol/timeframe topics.' },
            bidirectional: { type: 'boolean', description: 'True when both widgets should drive each other (default false).' },
            title: { type: 'string', description: 'Optional short link name.' }
          },
          required: ['sourceWidgetId', 'targetWidgetId']
        }
      },
      {
        name: 'list_links',
        description: 'List the existing inter-widget Wires (source, target, direction, enabled, and whether routing code exists). Call before link_widgets to avoid duplicates. The tool names still say "link" — the user-facing name is a wire.',
        input_schema: { type: 'object', properties: {} }
      },
      {
        name: 'list_screens',
        description: "List the workspace's screens (dashboards): id, name, widget count, and which one is active. Widgets are always created on the ACTIVE screen.",
        input_schema: { type: 'object', properties: {} }
      },
      {
        name: 'create_screen',
        description: 'Create a new empty screen (dashboard tab) and switch to it. Use when the user asks to build on a new/other screen.',
        input_schema: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Optional screen name (e.g. "Founder HQ").' } }
        }
      },
      {
        name: 'switch_screen',
        description: 'Go to another screen — and, with `workspace`, another workspace. The screen can be named, given by position ("2", "second", "last"), or "next"/"previous". Widgets created afterwards land on it.',
        input_schema: {
          type: 'object',
          properties: {
            screen: { type: 'string', description: 'Screen name, position, next/previous or id. Empty with `workspace` = that workspace\'s first screen.' },
            workspace: { type: 'string', description: 'The workspace to go to / search in (name, position or id).' }
          },
          required: ['screen']
        }
      }
    )
  }

  if (app) tools.push(...copilotAppToolDefs())
  else if (scope.messages === true) tools.push(SERVER_MESSAGES_TOOL)

  if (trading) {
    tools.push(
      {
        name: 'place_order',
        description: 'Submit an order on a connected broker. This ALWAYS opens a confirmation dialog and only executes if the user approves. Never call this unless the user asked to trade.',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Broker venue (e.g. "oanda"). Omit to use the only connected broker.' },
            account: { type: 'string', description: 'A specific sub-account.' },
            symbol: { type: 'string', description: 'Instrument to trade.' },
            side: { type: 'string', enum: ['buy', 'sell'], description: 'buy = long, sell = short.' },
            units: { type: 'number', description: 'Quantity (absolute, positive).' },
            type: { type: 'string', enum: ['market', 'limit'], description: "Order type (default 'market')." },
            price: { type: 'number', description: 'Limit price (required for limit orders).' }
          },
          required: ['symbol', 'side', 'units']
        }
      },
      {
        name: 'close_position',
        description: 'Close an open position on a connected broker. ALWAYS opens a confirmation dialog and only executes if the user approves.',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Broker venue.' },
            account: { type: 'string', description: 'A specific sub-account.' },
            symbol: { type: 'string', description: 'Instrument whose position to close.' },
            side: { type: 'string', enum: ['long', 'short'], description: 'Which side to close; omit for the whole position.' }
          },
          required: ['symbol']
        }
      }
    )
  }

  return tools
}

// ───────────────────────────── the crew ──────────────────────────────────

export const RUN_AGENTS_TOOL = 'run_agents'

/** The director's delegate tool: one call starts the whole crew at once. */
export function copilotCrewTool(): ToolDef {
  return {
    name: RUN_AGENTS_TOOL,
    description: `Start a crew of up to ${MAX_CREW} sub-agents that work AT THE SAME TIME, one per independent part of the request (one widget each for a dashboard, one research question each, one market each). Call it ONCE with the whole crew — never one call per agent. Each agent gets only its own task (it cannot see this conversation), works through its own tools (web search, data, widgets), and reports back RESULT / WIDGETS / OPEN ISSUES. The result is every agent's report; finish the seams yourself afterwards (wire widgets, arrange the screen, answer the user).`,
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short name for the crew\'s goal, shown above the board (e.g. "Crypto desk").' },
        agents: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_CREW,
          description: `1 to ${MAX_CREW} agents, one per independent part.`,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'A 2-5 word label for this agent (e.g. "BTC price chart").' },
              task: { type: 'string', description: 'The complete, self-contained task: what to find or build, the venue/symbol/timeframe, widget size, standard topics to emit or listen to, and the user\'s words that matter.' }
            },
            required: ['title', 'task']
          }
        }
      },
      required: ['agents']
    }
  }
}

/** The tool defs a crew lane gets: the reading tools plus widget building (see
 *  CREW_LANE_TOOL_NAMES — no trading, screen moves, wiring or delegation). */
export function crewLaneClientTools(scope: CopilotToolScope = {}): ToolDef[] {
  const allowed = new Set<string>(CREW_LANE_TOOL_NAMES)
  return copilotClientTools({ ...scope, trading: false }).filter((t) => allowed.has(t.name))
}

export interface CrewAgentSpec {
  title: string
  task: string
}

/** Validate run_agents input: 1..MAX_CREW agents with a task each. Never throws. */
export function parseCrewInput(input: Record<string, unknown>): { title?: string, agents: CrewAgentSpec[], error?: string } {
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 80) : undefined
  const raw = Array.isArray(input.agents) ? input.agents : []
  const agents: CrewAgentSpec[] = []
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>
    const task = typeof o.task === 'string' ? o.task.trim() : ''
    if (!task) continue
    const label = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 80) : task.slice(0, 40)
    agents.push({ title: label, task: task.slice(0, 6000) })
  }
  if (!agents.length) return { title, agents, error: 'run_agents needs agents: [{ title, task }, …] — one entry per independent part.' }
  return { title, agents: agents.slice(0, MAX_CREW) }
}

// ───────────────────────────── the executor ──────────────────────────────

/** Cap a value's JSON so a big result never blows the token budget. */
function capJson(value: unknown, maxChars = 6000): string {
  let s: string
  try {
    s = JSON.stringify(value)
  } catch {
    s = String(value)
  }
  return s.length > maxChars ? `${s.slice(0, maxChars)}… (truncated)` : s
}

type Capability = 'calendarEvents' | 'mailThreads' | 'fetchChats' | 'query' | 'fetchSheet' | 'fetchFeed' | 'vectorSearch' | 'fetchAccount' | 'placeOrder' | 'closePosition'

/** Optional UI hooks the executor can call while a tool is still running. */
export interface CopilotExecutorHooks {
  /** Patch the live timeline step for `toolUseId` — used to bind a widget build to
   *  its step the instant the shell exists, so the card can stream its code. */
  onProgress?: (toolUseId: string, patch: CopilotToolProgress) => void
}

/** Build the executor the agent loop calls for each client tool. */
export function makeCopilotExecutor(deps: CopilotToolDeps, hooks: CopilotExecutorHooks = {}): ToolExecutor {
  /** Resolve a venue that has `capability`, honoring an explicit id or scanning
   *  connected venues (mirrors useWidgetBridge.resolveCapable). */
  function resolveCapable(explicit: string | undefined, capability: Capability): { venueId: string, provider: MarketProvider, conn: ProviderConnection | null } {
    if (explicit) {
      const provider = deps.providers[explicit]
      if (!provider) throw new Error(`Unknown venue: ${explicit}`)
      if (!provider[capability]) throw new Error(`${provider.name} does not support this operation`)
      const conn = deps.runtimeConnFor(explicit)
      // Same gate as the widget bridge: a connection whose secrets this device
      // couldn't read must not be called — the model would otherwise be handed a
      // venue-shaped 400 and reason about the wrong failure.
      assertCredentialsAvailable(provider.name, conn)
      return { venueId: explicit, provider, conn }
    }
    for (const id of deps.connectedVenueIds()) {
      const provider = deps.providers[id]
      if (provider && provider[capability]) {
        const conn = deps.runtimeConnFor(id)
        assertCredentialsAvailable(provider.name, conn)
        return { venueId: id, provider, conn }
      }
    }
    const hint =
      capability === 'query' ? 'a database (e.g. ClickHouse)'
      : capability === 'fetchSheet' ? 'a spreadsheet (e.g. Google Sheets)'
      : capability === 'vectorSearch' ? 'a vector database (e.g. Qdrant)'
      : capability === 'fetchFeed' ? 'a social account (e.g. Telegram, X)'
      : capability === 'calendarEvents' ? 'a calendar (Google Calendar)'
      : capability === 'mailThreads' ? 'a mailbox (Gmail)'
      : capability === 'fetchChats' ? 'WhatsApp'
      : 'a broker (e.g. OANDA)'
    throw new Error(`No connected venue for this. Ask the user to connect ${hint} in the Connections panel.`)
  }

  const executeAppTool = deps.app
    ? makeAppToolExecutor(deps.app, { createWidget: deps.createWidget })
    : null

  return async function executeTool(name, input, toolUseId): Promise<ToolResult> {
    try {
      if (isAppTool(name)) {
        if (!executeAppTool) return { content: `${name} is not available here — it needs the live app.`, isError: true }
        const res = await executeAppTool(name, input)
        if (res) return res
      }
      switch (name) {
        case 'list_connections': {
          const cards = deps.providerInfo()
          const connected = cards.filter((c) => c.connected)
          return {
            content: connected.length
              ? `Connected venues:\n${connected.map((c) => `- ${c.id} (${c.name}): ${Object.entries(c.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ')}`).join('\n')}`
              : 'No venues are connected. Tell the user to open the Connections panel to add one.',
            meta: { connected }
          }
        }

        case 'query_database': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'query')
          const params: QueryParams = { sql: String(input.sql ?? ''), provider: provider.id, limit: input.limit as number | undefined }
          const res = await provider.query!(params, conn)
          return { content: `Returned ${res.rowCount} row(s). Columns: ${res.columns.join(', ')}.\n${capJson(res.rows)}`, meta: { columns: res.columns, rowCount: res.rowCount, rows: res.rows.slice(0, 50) } }
        }

        case 'read_sheet': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'fetchSheet')
          const spreadsheet = input.spreadsheet as string | undefined
          if (input.tabs === true) {
            const tabs = provider.listSheetTabs ? await provider.listSheetTabs({ spreadsheet, provider: provider.id }, conn) : []
            return { content: `Tabs in the spreadsheet:\n${capJson(tabs)}`, meta: { venueId: provider.id, tabs } }
          }
          const params: SheetParams = {
            provider: provider.id,
            spreadsheet,
            sheet: input.sheet as string | undefined,
            range: input.range as string | undefined,
            header: input.header as boolean | undefined,
            limit: input.limit as number | undefined
          }
          const table = await provider.fetchSheet!(params, conn)
          return {
            content: `Returned ${table.rowCount} row(s) from ${table.sheet || 'the first tab'}. Columns: ${table.columns.join(', ')}.\n${capJson(table.rows)}`,
            meta: { venueId: provider.id, columns: table.columns, rowCount: table.rowCount, rows: table.rows.slice(0, 50), sheet: table.sheet, range: table.range }
          }
        }

        case 'calendar': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'calendarEvents')
          const action = String(input.action ?? 'list')
          const win: CalendarListParams = { provider: provider.id, days: input.days as number | undefined, from: input.from as string | undefined, to: input.to as string | undefined, limit: input.limit as number | undefined }
          if (action === 'list') {
            const events = await provider.calendarEvents!(win, conn)
            return { content: `${events.length} event(s).\n${capJson(events)}`, meta: { venueId: provider.id, count: events.length, events } }
          }
          if (action === 'busy') {
            const busy = provider.calendarBusy ? await provider.calendarBusy(win, conn) : []
            return { content: `${busy.length} busy interval(s).\n${capJson(busy)}`, meta: { venueId: provider.id, busy } }
          }
          if (action !== 'create' && action !== 'update' && action !== 'delete') throw new Error(`Unknown calendar action: ${action}`)
          if (!deps.app) return { content: 'Changing the calendar needs the live app (it asks the user to confirm) — it is not available here.', isError: true }
          const event: CalendarEventInput | undefined = action === 'delete' ? undefined : {
            title: String(input.title ?? ''), allDay: input.allDay === true, start: String(input.start ?? ''), end: String(input.end ?? ''),
            description: input.description as string | undefined, location: input.location as string | undefined
          }
          const id = input.id as string | undefined
          if (action !== 'create' && !id) throw new Error(`calendar ${action} needs the event id`)
          const when = event ? `${event.start} → ${event.end}${event.allDay ? ' (all day)' : ''}` : ''
          const ok = await deps.app.confirm({
            action: action === 'create' ? 'calendarCreate' : action === 'update' ? 'calendarUpdate' : 'calendarDelete',
            args: { title: (event?.title ?? String(input.title ?? '')) || 'this event' },
            detail: event ? [event.title, when, event.location].filter(Boolean).join('\n') : `Event ${id}`,
            danger: action === 'delete'
          })
          if (!ok) return { content: 'Calendar not changed — the user declined the confirmation.', meta: { declined: true } }
          if (action === 'create') {
            const created = await provider.calendarCreate!({ provider: provider.id, event }, conn)
            return { content: `Created "${created.title}" (id ${created.id}).`, meta: { event: created } }
          }
          if (action === 'update') {
            const updated = await provider.calendarUpdate!({ provider: provider.id, id, event }, conn)
            return { content: `Updated "${updated.title}".`, meta: { event: updated } }
          }
          await provider.calendarDelete!({ provider: provider.id, id }, conn)
          return { content: 'Event deleted.', meta: { deleted: id } }
        }

        case 'mail': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'mailThreads')
          const action = String(input.action ?? 'list')
          if (action === 'list') {
            const params: MailListParams = { provider: provider.id, q: input.q as string | undefined, limit: (input.limit as number | undefined) ?? 20 }
            const res = await provider.mailThreads!(params, conn)
            return { content: `${res.threads.length} thread(s).\n${capJson(res.threads)}`, meta: { venueId: provider.id, count: res.threads.length, threads: res.threads } }
          }
          const id = input.id as string | undefined
          if (!id) throw new Error(`mail ${action} needs the thread id`)
          if (action === 'read') {
            const messages = await provider.mailThread!({ provider: provider.id, id }, conn)
            return { content: `${messages.length} message(s).\n${capJson(messages)}`, meta: { venueId: provider.id, messages } }
          }
          if (action !== 'reply') throw new Error(`Unknown mail action: ${action}`)
          if (!deps.app) return { content: 'Sending mail needs the live app (it asks the user to confirm) — it is not available here.', isError: true }
          const text = String(input.text ?? '').trim()
          if (!text) throw new Error('mail reply needs the reply text')
          const thread = await provider.mailThread!({ provider: provider.id, id }, conn)
          const lastIn = [...thread].reverse().find((m) => m.direction === 'inbound') ?? thread[thread.length - 1]
          const to = lastIn?.fromEmail || 'the sender'
          const ok = await deps.app.confirm({
            action: 'mailReply',
            args: { to },
            detail: `To: ${to}\nRe: ${lastIn?.subject ?? ''}\n\n${text}`
          })
          if (!ok) return { content: 'Reply not sent — the user declined the confirmation.', meta: { declined: true } }
          const sent = await provider.mailReply!({ provider: provider.id, id, text, cc: input.cc as string[] | undefined }, conn)
          return { content: `Reply sent to ${sent.to}.`, meta: { to: sent.to } }
        }

        case 'whatsapp': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'fetchChats')
          const action = String(input.action ?? 'chats')
          if (action === 'chats') {
            const chats = await provider.fetchChats!({ provider: provider.id, q: input.q as string | undefined, limit: (input.limit as number | undefined) ?? 30 }, conn)
            return { content: `${chats.length} chat(s).\n${capJson(chats)}`, meta: { venueId: provider.id, count: chats.length, chats } }
          }
          const chat = input.chat as string | undefined
          if (!chat) throw new Error(`whatsapp ${action} needs the chat id`)
          if (action === 'read') {
            const messages = await provider.fetchChatMessages!({ provider: provider.id, chat, limit: (input.limit as number | undefined) ?? 50, before: input.before as string | undefined }, conn)
            return { content: `${messages.length} message(s).\n${capJson(messages)}`, meta: { venueId: provider.id, messages } }
          }
          if (action !== 'send') throw new Error(`Unknown whatsapp action: ${action}`)
          if (!deps.app) return { content: 'Sending WhatsApp messages needs the live app (it asks the user to confirm) — it is not available here.', isError: true }
          const text = String(input.text ?? '').trim()
          if (!text) throw new Error('whatsapp send needs the message text')
          // Name the recipient in the dialog from the chat list; an unknown id fails at the worker.
          const known = (await provider.fetchChats!({ provider: provider.id, limit: 100 }, conn)).find((c) => c.id === chat)
          if (!known) throw new Error('Unknown chat: messages can only be sent into existing chats — call chats first')
          const ok = await deps.app.confirm({
            action: 'whatsappSend',
            args: { to: known.name },
            detail: `To: ${known.name}${known.isGroup ? ' (group)' : ''}\n\n${text}`
          })
          if (!ok) return { content: 'Message not sent — the user declined the confirmation.', meta: { declined: true } }
          const sent = await provider.sendChatMessage!({ provider: provider.id, chat, text }, conn)
          return { content: `Message sent to ${known.name}.`, meta: { id: sent.id } }
        }

        case 'market_history': {
          const symbol = String(input.symbol ?? '')
          const venueId = (input.venueId as string | undefined) || deps.defaultProviderFor(symbol)
          const provider = deps.providers[venueId]
          if (!provider) throw new Error(`Unknown market venue: ${venueId}`)
          const conn = deps.runtimeConnFor(venueId)
          assertCredentialsAvailable(provider.name, conn)
          const params: DataParams = { symbol, interval: input.interval as string | undefined, limit: (input.limit as number | undefined) ?? 200, provider: venueId }
          const candles = await provider.fetchHistory(params, conn)
          const first = candles[0]
          const last = candles[candles.length - 1]
          return {
            content: candles.length
              ? `${candles.length} candles for ${symbol} on ${venueId}. First close ${first?.close}, last close ${last?.close}.\n${capJson(candles.slice(-100))}`
              : `No candles returned for ${symbol} on ${venueId}.`,
            meta: { venueId, symbol, count: candles.length, candles: candles.slice(-100) }
          }
        }

        case 'social_feed': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'fetchFeed')
          const params: SocialFeedParams = { provider: provider.id, channel: input.channel as string | undefined, query: input.query as string | undefined, limit: (input.limit as number | undefined) ?? 25 }
          const posts = await provider.fetchFeed!(params, conn)
          return { content: `${posts.length} post(s) from ${provider.id}.\n${capJson(posts)}`, meta: { venueId: provider.id, count: posts.length, posts } }
        }

        case 'vector_search': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'vectorSearch')
          const collection = input.collection as string | undefined
          if (!collection) {
            const cols = provider.listCollections ? await provider.listCollections(conn) : []
            return { content: `Collections on ${provider.id}:\n${capJson(cols)}`, meta: { venueId: provider.id, collections: cols } }
          }
          const vector = input.vector as number[] | undefined
          const id = input.id as string | number | undefined
          if (vector || id != null) {
            const params: DbSearchParams = { collection, vector, id, limit: (input.limit as number | undefined) ?? 10 }
            const points = await provider.vectorSearch!(params, conn)
            return { content: `${points.length} match(es) in ${collection}.\n${capJson(points)}`, meta: { venueId: provider.id, collection, points } }
          }
          // No query vector: browse the first page so the model can inspect the data.
          const page = provider.vectorScroll ? await provider.vectorScroll({ collection, limit: (input.limit as number | undefined) ?? 20 }, conn) : { points: [], nextOffset: null }
          return { content: `First points of ${collection} (no query vector given; semantic text search needs an embedding):\n${capJson(page.points)}`, meta: { venueId: provider.id, collection, points: page.points } }
        }

        case 'account_snapshot': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'fetchAccount')
          const account = await provider.fetchAccount!(conn)
          const positions = provider.fetchPositions ? await provider.fetchPositions(conn) : []
          return { content: `Account on ${provider.id}: balance ${account.balance} ${account.currency}, NAV ${account.nav}, ${positions.length} open position(s).\n${capJson({ account, positions })}`, meta: { venueId: provider.id, account, positions } }
        }

        case 'generate_media': {
          if (!deps.generateMedia) return { content: 'Media generation needs a signed-in account.', isError: true }
          const media = await deps.generateMedia(generateMediaInput(input))
          return { content: `Generated (${media.model}, ${media.credits} credits): ${media.url}`, meta: media }
        }
        case 'list_widgets': {
          const widgets = deps.listWidgets()
          const pct = (v: number) => `${Math.round(v * 100)}%`
          const line = (w: CopilotWidgetInfo) =>
            w.geom
              ? `- ${w.id}: ${w.title} — at ${pct(w.geom.fx)},${pct(w.geom.fy)} size ${pct(w.geom.fw)}×${pct(w.geom.fh)}`
              : `- ${w.id}: ${w.title}`
          return { content: widgets.length ? `Widgets on the active screen (positions/sizes as % of canvas):\n${widgets.map(line).join('\n')}` : 'No widgets on this screen yet.', meta: { widgets } }
        }

        case 'read_widget': {
          const widgetId = String(input.widgetId ?? '').trim()
          if (!widgetId) throw new Error('read_widget requires a widgetId (from list_widgets)')
          const [state, record] = await Promise.all([
            deps.getWidgetState(widgetId),
            deps.getWidgetRecord?.(widgetId).catch(() => undefined)
          ])
          const box = deps.listWidgets().find((w) => w.id === widgetId)
          const version = record?.versions.find((v) => v.id === record.activeVersionId) ?? record?.versions.at(-1) ?? null
          return {
            content: formatWidgetReadout({ widgetId, title: box?.title, version, versionCount: record?.versions.length, state, offset: Number(input.offset ?? 0) }),
            meta: { widgetId, state, versionId: version?.id ?? null }
          }
        }

        case 'create_widget': {
          const prompt = String(input.prompt ?? '').trim()
          if (!prompt) throw new Error('create_widget requires a prompt')
          const title = typeof input.title === 'string' ? input.title.trim() || undefined : undefined
          const size = WIDGET_SIZE_PRESETS.includes(input.size as CopilotSizePreset) ? (input.size as CopilotSizePreset) : undefined
          const background = input.background === true
          // Bind the timeline step to the widget as soon as its box exists — the code
          // then streams into the step's window while this call is still awaiting.
          const onShell = (shell: { id: string, title: string }) => {
            hooks.onProgress?.(toolUseId, { build: { widgetId: shell.id, mode: 'create', title: shell.title } })
          }
          const created = background
            ? await deps.createWidget(prompt, title, size, onShell, { background })
            : await deps.createWidget(prompt, title, size, onShell)
          if (background && !created.question) {
            return {
              content: `Started building the widget "${created.title}" (id ${created.id}) on the active screen. It fills in on its own when the build finishes and the user is told — don't wait for it.`,
              meta: { ...created, background: true }
            }
          }
          // The widget agent asked a clarifying question rather than building. The
          // widget shell and its thread are live on the canvas — say so, so the model
          // relays the question instead of reporting a finished widget.
          if (created.question) {
            const options = (created.options ?? []).filter((o) => o.trim())
            // Hand the answers to the UI so they render as buttons, and tell the
            // model they are already on screen — otherwise it repeats them as a
            // numbered list and the user answers a question twice.
            if (options.length) {
              hooks.onProgress?.(toolUseId, { ask: { question: created.question, options } })
            }
            return {
              content: `Added the widget "${created.title}" (id ${created.id}) on the active screen, but it needs more detail before it can build. It asked: ${created.question}${
                options.length
                  ? `\nThe user is being shown these answers as buttons: ${options.map((o) => `"${o}"`).join(', ')} — relay the question in one short line and do NOT list the options again.`
                  : ''
              }`,
              meta: created
            }
          }
          // Compose the screen around the new box: a generated dashboard is always a
          // gapless, full-bleed layout, never a widget sitting in a preset slot with
          // holes around it. Purely visual, so a failure here must not fail the build.
          let tidy = { moved: 0, skipped: false }
          try {
            tidy = deps.tidyLayout()
          } catch {
            /* layout is a finish, not a precondition */
          }
          // Say WHY the screen wasn't recomposed, so the model can offer instead of
          // the user wondering why their new widget landed in a gap.
          const note = tidy.skipped
            ? ' The screen was left exactly as the user arranged it (they moved boxes here by hand) — offer to re-compose it if the new widget looks out of place.'
            : tidy.moved
              ? ` The screen was re-composed (${tidy.moved} box(es) moved) so it fills the canvas with no gaps.`
              : ''
          return {
            content: `Created the widget "${created.title}" (id ${created.id}) on the active screen.${note}`,
            meta: { ...created, layout: tidy }
          }
        }

        case 'arrange_widgets': {
          const raw = Array.isArray(input.layout) ? input.layout : []
          const items = raw
            .map((r) => {
              const o = r as Record<string, unknown>
              // Tolerate percentages: any coordinate > 1 is read as a percent.
              const frac = (v: unknown) => {
                const n = Number(v)
                if (!Number.isFinite(n)) return NaN
                return n > 1 ? n / 100 : n
              }
              return { id: String(o.widgetId ?? ''), fx: frac(o.x), fy: frac(o.y), fw: frac(o.w), fh: frac(o.h) }
            })
            .filter((it) => it.id && [it.fx, it.fy, it.fw, it.fh].every(Number.isFinite))
          if (!items.length) throw new Error('arrange_widgets requires a layout array of { widgetId, x, y, w, h }')
          const moved = deps.arrangeWidgets(items)
          if (!moved) throw new Error('No widgets matched — check the ids with list_widgets (group members cannot be arranged).')
          return { content: `Arranged ${moved} widget(s) — the screen was tiled edge to edge from that intent, so there are no gaps or overlaps.`, meta: { moved } }
        }

        case 'refine_widget': {
          const widgetId = String(input.widgetId ?? '').trim()
          const prompt = String(input.prompt ?? '').trim()
          if (!widgetId || !prompt) throw new Error('refine_widget requires widgetId and prompt')
          // The target already exists, so its code can stream into the step immediately.
          hooks.onProgress?.(toolUseId, { build: { widgetId, mode: 'refine' } })
          const refined = await deps.refineWidget(widgetId, prompt)
          return { content: `Updated the widget "${refined.title}" (id ${refined.id}) — the new version is live.`, meta: refined }
        }

        case 'link_widgets': {
          const source = String(input.sourceWidgetId ?? '').trim()
          const target = String(input.targetWidgetId ?? '').trim()
          if (!source || !target) throw new Error('link_widgets requires sourceWidgetId and targetWidgetId')
          if (source === target) throw new Error('link_widgets needs two DIFFERENT widgets')
          const behavior = typeof input.behavior === 'string' && input.behavior.trim()
            ? input.behavior.trim()
            : "Mirror the standard topics: forward 'symbol' and 'timeframe' events from the source widget to the target widget."
          const link = await deps.linkWidgets(source, target, {
            prompt: behavior,
            bidirectional: input.bidirectional === true,
            title: typeof input.title === 'string' ? input.title.trim() || undefined : undefined
          })
          const route = `"${link.sourceTitle}" ${link.bidirectional ? '<->' : '->'} "${link.targetTitle}"`
          return {
            content: `${link.updated ? 'Re-generated the existing wire' : 'Wired the widgets'}: "${link.title}" (id ${link.id}) ${route} is live — ${behavior}`,
            meta: link
          }
        }

        case 'list_links': {
          const links = await deps.listLinks()
          return {
            content: links.length
              ? `Inter-widget wires:\n${links.map((l) => `- ${l.id}: "${l.title}" ${l.sourceWidgetId} ${l.bidirectional ? '<->' : '->'} ${l.targetWidgetId}${l.enabled ? '' : ' (disabled)'}${l.hasCode ? '' : ' (NO CODE — routes nothing)'}`).join('\n')}`
              : 'No wires exist yet.',
            meta: { links }
          }
        }

        case 'list_screens': {
          const screens = deps.listScreens()
          return {
            content: `Screens in this workspace:\n${screens.map((s) => `- ${s.id}: "${s.name}" (${s.widgetCount} widget${s.widgetCount === 1 ? '' : 's'})${s.active ? ' — ACTIVE' : ''}`).join('\n')}`,
            meta: { screens }
          }
        }

        case 'create_screen': {
          const name = typeof input.name === 'string' ? input.name.trim() || undefined : undefined
          const screen = deps.createScreen(name)
          return { content: `Created screen "${screen.name}" (id ${screen.id}) and switched to it. New widgets land here.`, meta: screen }
        }

        case 'switch_screen': {
          const target = String(input.screen ?? '').trim()
          const workspace = typeof input.workspace === 'string' ? input.workspace.trim() : ''
          if (deps.app) {
            // Resolve across every workspace (names, positions, next/previous) — the
            // same resolver the server and Kwami's fast path use.
            const r = resolveScreen({ screen: target, workspace }, deps.app.tree())
            if (!r.ok) throw new Error(r.error)
            await deps.app.goToScreen(r.value.workspace.id, r.value.screen.id)
            return {
              content: `Now on "${screenPath(r.value)}" (screen id ${r.value.screen.id}). New widgets land here. ${deps.app.where()}`,
              meta: { id: r.value.screen.id, name: r.value.screen.name, workspaceId: r.value.workspace.id }
            }
          }
          if (!target) throw new Error('switch_screen requires a screen id or name')
          const screen = deps.switchScreen(target)
          return { content: `Switched to screen "${screen.name}" (id ${screen.id}). New widgets land here.`, meta: screen }
        }

        case 'place_order': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'placeOrder')
          const symbol = String(input.symbol ?? '')
          const side = input.side === 'sell' ? 'sell' : 'buy'
          const magnitude = Math.abs(Number(input.units ?? 0))
          const type = input.type === 'limit' ? 'limit' : 'market'
          const price = input.price as number | undefined
          const account = input.account as string | undefined
          const ok = await deps.requestOrderConfirm({ kind: 'order', venue: provider.id, account, symbol, side, units: magnitude, type, price })
          if (!ok) return { content: 'Order not placed — the user declined the confirmation.', meta: { declined: true } }
          const params: OrderParams = { provider: provider.id, account, symbol, units: side === 'sell' ? -magnitude : magnitude, type, price }
          const result = await provider.placeOrder!(params, conn)
          return { content: `Order ${result.status}: ${result.units} ${result.instrument}${result.price != null ? ` @ ${result.price}` : ''}${result.reason ? ` (${result.reason})` : ''}.`, meta: { result } }
        }

        case 'close_position': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'closePosition')
          const symbol = String(input.symbol ?? '')
          const side = input.side === 'long' || input.side === 'short' ? input.side : undefined
          const account = input.account as string | undefined
          const ok = await deps.requestOrderConfirm({ kind: 'closePosition', venue: provider.id, account, symbol, side })
          if (!ok) return { content: 'Position not closed — the user declined the confirmation.', meta: { declined: true } }
          const params: ClosePositionParams = { provider: provider.id, account, symbol, side }
          const result = await provider.closePosition!(params, conn)
          return { content: `Close ${result.status}: ${result.units} ${result.instrument}${result.reason ? ` (${result.reason})` : ''}.`, meta: { result } }
        }

        default:
          return { content: `Unknown tool: ${name}`, isError: true }
      }
    } catch (e) {
      return { content: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }
}

/** A short mono "command" title for the timeline step. */
export function copilotToolTitle(name: string): string {
  switch (name) {
    case 'web_search': return 'web.search'
    case 'list_connections': return 'connections.list'
    case 'query_database': return 'db.query'
    case 'read_sheet': return 'sheet.read'
    case 'calendar': return 'calendar'
    case 'mail': return 'mail'
    case 'whatsapp': return 'whatsapp'
    case 'market_history': return 'market.history'
    case 'social_feed': return 'social.feed'
    case 'vector_search': return 'vector.search'
    case 'account_snapshot': return 'broker.account'
    case 'list_widgets': return 'widgets.list'
    case 'read_widget': return 'widget.read'
    case 'create_widget': return 'widget.create'
    case 'refine_widget': return 'widget.refine'
    case 'arrange_widgets': return 'widgets.arrange'
    case 'link_widgets': return 'widgets.link'
    case 'list_links': return 'links.list'
    case 'list_screens': return 'screens.list'
    case 'create_screen': return 'screen.create'
    case 'switch_screen': return 'screen.switch'
    case 'place_order': return 'broker.order'
    case 'close_position': return 'broker.close'
    case 'run_agents': return 'crew.run'
    case 'app_state': return 'app.state'
    case 'open_surface': return 'app.open'
    case 'close_surface': return 'app.close'
    case 'manage_workspace': return 'workspace.manage'
    case 'manage_screen': return 'screen.manage'
    case 'widget_action': return 'widget.action'
    case 'build_dashboard': return 'dashboard.build'
    case 'look': return 'screen.look'
    case 'read_widget_data': return 'widget.data'
    case 'app_settings': return 'app.settings'
    case 'canvas_elements': return 'canvas.elements'
    case 'add_content': return 'content.add'
    case 'web_widget': return 'web.drive'
    case 'phone': return 'phone'
    case 'screen_recording': return 'screen.record'
    case 'arrange_canvas': return 'canvas.arrange'
    case 'revert_last_change': return 'layout.revert'
    case 'find_people': return 'people.find'
    case 'messages': return 'messages'
    case 'notifications': return 'notifications'
    case 'community_post': return 'community.post'
    case 'marketplace': return 'marketplace'
    case 'library': return 'library'
    default: return name
  }
}

/** Map a tool name → a UI "kind" (icon/category) for the timeline. */
export function copilotToolKind(name: string): string {
  switch (name) {
    case 'web_search': return 'search'
    case 'query_database': return 'db'
    case 'read_sheet': return 'db'
    case 'calendar':
    case 'mail':
    case 'whatsapp': return 'social'
    case 'market_history': return 'market'
    case 'social_feed': return 'social'
    case 'vector_search': return 'vector'
    case 'account_snapshot': return 'account'
    case 'list_widgets':
    case 'read_widget':
    case 'arrange_widgets':
    case 'list_screens':
    case 'create_screen':
    case 'switch_screen': return 'widget'
    case 'link_widgets':
    case 'list_links': return 'link'
    case 'create_widget':
    case 'refine_widget': return 'build'
    case 'place_order':
    case 'close_position': return 'trade'
    case 'list_connections': return 'plug'
    case 'run_agents': return 'crew'
    case 'build_dashboard': return 'build'
    case 'look': return 'look'
    case 'find_people':
    case 'messages':
    case 'community_post': return 'social'
    case 'notifications': return 'bell'
    case 'app_state':
    case 'open_surface':
    case 'close_surface':
    case 'manage_workspace':
    case 'manage_screen':
    case 'widget_action':
    case 'canvas_elements':
    case 'add_content':
    case 'web_widget':
    case 'phone':
    case 'screen_recording':
    case 'arrange_canvas':
    case 'app_settings':
    case 'revert_last_change':
    case 'marketplace':
    case 'library':
    case 'read_widget_data': return 'app'
    default: return 'tool'
  }
}
