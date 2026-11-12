// The widget codegen tool loop — shared, transport-agnostic, so private (BYOK,
// browser→Anthropic) and platform (Nitro→Anthropic) modes get IDENTICAL retrieval
// behaviour. The caller supplies the Anthropic client and a tool executor; this
// module owns the multi-turn orchestration and the streaming/turn-reset protocol.
//
// Why share it: the only thing that differs between modes is who holds the key and
// who reads the docs. Keeping the loop (and the tool schema) in one place means the
// two modes can never drift in which tools exist, how thinking blocks are carried
// across turns, or how intermediate (tool-call) turns are suppressed.

import { PLOT_DATA_TOOL, RUN_JS_TOOL, parsePlotSpec, type PlotSpec } from './replTool'
import { FAST_MODE_BETA, cachedSystem, codegenMinOutputTokens, isAlwaysThinkingModel, normalizeEffort, normalizeThinking, serverFallbackParams } from './config'
import { CodegenOutputTruncatedError } from './credits'
import { addUsage, usageFromMessage, zeroUsage, type TokenUsage } from './usage'
import type { ActivityLoopPhase, AgentActivity, AgentLogActivity, PlanActivity } from './activity'
import { runTurnPlanner, teamHandoff, type TeamState, type TurnPlan } from './turnPlanner'
import { SOLO_DELEGATION_REFUSAL, TURBO_MAX_AGENTS, buildAgentLifetime, buildAgentRoundBudget, buildAgentWidth, researchAgentCap, teamModeNote, type TeamMode } from './teamMode'
import type { TurnTimer } from './turnTimings'
import { createStaggerGate } from '~/crew/crewGate'
import { SUBAGENT_MAX_ROUNDS, SUBAGENT_TOOLS, buildAgentBrief, normalizeOwnedFiles, ownedPath, stripFencedCode, type SubagentRole } from './agentBrief'
import { toolMetaFromResult, type ToolCallContext, type ToolExecution, type WidgetTodoItem, type WidgetToolMeta } from './turnEvents'
import { MAX_VERIFY_PROBES, buildVerifierRepairPrompt, probeIssue, unprobedHttpUrls } from './probe'
import { MANIFEST_PATH, canonicalTree, scannableCode, type WidgetFile } from '~/widgets/files'
import { pgSafeText } from '~/sync/pgSafe'
import { MAX_SPLIT_CALLS, oversizedModules, splitModulesPrompt } from './granularity'

/** A model-facing tool definition (structurally an Anthropic.Tool; typed locally
 *  so this module imports no SDK and stays usable on both client and server). */
export interface ToolDef {
  name: string
  description: string
  input_schema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
  }
  /**
   * Stream this tool's input as it is generated instead of after the API has buffered
   * and validated each whole parameter. Without it a write_file of a 30KB module was
   * held back until the model had finished writing it — measured: 33 s of nothing,
   * then the entire file in one event. The API no longer validates such an input, so
   * the loop does (see invalidToolInput). Only on the tools that carry file bodies.
   */
  eager_input_streaming?: boolean
}

/** The single retrieval tool: pull one venue reference doc on demand. The paths it
 *  accepts are the ones injected into the prompt under "Available reference docs". */
// Armed per-call rather than listed in WIDGET_CHAT_TOOLS — see apiSpecTool.
import { WRITE_API_SPEC_TOOL, applyApiSpecTool } from '~/codegen/apiSpecTool'
import type { WidgetApiSpec } from '~/widgets/apiSpec'

export const WIDGET_DOC_TOOLS: ToolDef[] = [
  {
    name: 'get_venue_doc',
    description:
      "Read the full text of one venue API reference doc listed under \"Available reference docs\" " +
      'in the request. Call it BEFORE writing code that depends on exact endpoint paths, ' +
      'parameter names, symbol formats or response fields. Pass the path exactly as listed, ' +
      "e.g. 'oanda/v20/endpoints/Order.md'.",
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Doc path exactly as listed in Available reference docs.' }
      },
      required: ['path']
    }
  }
]

/** The endpoint-verification tool: GET a public keyless https endpoint through the
 *  SAME server proxy ctx.data.http() uses at runtime, mid-generation, so the model
 *  can confirm an endpoint exists and read its real response shape before writing
 *  code that depends on it. Result formatting lives in codegen/probe.ts (shared by
 *  all three executors). */
export const PROBE_URL_TOOL: ToolDef = {
  name: 'probe_url',
  description:
    'Fetch a public keyless https endpoint RIGHT NOW, through the same server proxy ' +
    'ctx.data.http() uses at runtime, and see the real HTTP status plus response body (truncated). ' +
    'GET by default; pass method:"POST" with `body` (and `contentType`) for the query APIs whose ' +
    'query cannot fit in a URL — SPARQL (application/sparql-query), Overpass QL (text/plain), ' +
    'GraphQL (application/json). PROBE THOSE TOO: a query that names a wrong property or tag is ' +
    'syntactically perfect and silently returns zero rows, and a GET of those endpoints proves ' +
    'nothing (Overpass answers 400 without a query, SPARQL endpoints simply hang). Check the row ' +
    'count you actually got back before shipping the query. ' +
    'Use it while building to verify any endpoint you have not already confirmed in this ' +
    'conversation and to read the REAL response shape before writing parsing code — never ship ' +
    'a URL written from memory unprobed. Same rules as ctx.data.http(): https only, credentials ' +
    'are never attached (do not probe authenticated venue APIs), a non-2xx status is returned, ' +
    'not thrown. The result is for YOU during this build; the widget itself must still call ' +
    'ctx.data.http({ url }) at runtime.',
  input_schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The absolute https URL to fetch.' },
      as: {
        type: 'string',
        enum: ['json', 'text'],
        description: "How to read the body (default 'json'; JSON parse failures fall back to raw text)."
      },
      method: {
        type: 'string',
        enum: ['GET', 'POST'],
        description: "Default 'GET'. Use 'POST' only for query APIs that require it (SPARQL, Overpass QL, GraphQL)."
      },
      body: {
        type: 'string',
        description: 'The request body for a POST — the query itself, sent verbatim.'
      },
      contentType: {
        type: 'string',
        description:
          "The POST body's content type: 'application/sparql-query', 'text/plain' for Overpass QL, "
          + "'application/json' for GraphQL (the default)."
      },
      headers: {
        type: 'object',
        additionalProperties: { type: 'string' },
        description:
          'Optional request headers, the same safe subset ctx.data.http() forwards: accept, '
          + 'accept-language and x-tenant (multi-tenant public APIs such as LiveTrail, which '
          + "answers 'X-Tenant not provided' without it). Anything else is dropped."
      }
    },
    required: ['url']
  }
}

/** The directory-search tool: find a keyless public API by topic across all ~700
 *  entries at once. The prompt can only afford to carry the 47 category NAMES, so
 *  without this the model has to guess which category owns its subject before it can
 *  read one — and most real requests ("tide times", "air quality") sit under a
 *  category nobody would guess. Result formatting lives in codegen/publicApiSearch.ts
 *  (shared by all three executors). */
export const SEARCH_PUBLIC_APIS_TOOL: ToolDef = {
  name: 'search_public_apis',
  description:
    'Search the Public APIs directory — ~700 authentication-free https APIs across ~47 categories — ' +
    'by topic, matching each entry\'s name AND description. Use it whenever no venue capability card ' +
    'covers the request and you need a keyless source, INSTEAD of guessing which category doc to read ' +
    'or inventing an endpoint from memory. Returns name, category, description and a DOCUMENTATION ' +
    'link (not an endpoint): derive the endpoint from those docs, then confirm it with probe_url ' +
    'before writing code. Every result is keyless, so the widget calls it with ctx.data.http({ url }).',
  input_schema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          "One or two topic words, e.g. 'earthquake', 'holidays', 'air quality'. Matched as a " +
          'substring against name and description, so prefer a broad word over a long phrase.'
      }
    },
    required: ['query']
  }
}

/** One-shot generation toolset: reference docs (when any are indexed) + the probe +
 *  the directory search. Shared by the Nitro route and the BYOK client so the two
 *  modes can't drift. */
export function widgetGenerationTools(hasDocs: boolean): ToolDef[] {
  return hasDocs
    ? [...WIDGET_DOC_TOOLS, PROBE_URL_TOOL, SEARCH_PUBLIC_APIS_TOOL]
    : [PROBE_URL_TOOL, SEARCH_PUBLIC_APIS_TOOL]
}

/** The tool the CHAT loop calls to create or replace the widget's code. Separating
 *  the module source from the assistant's prose (which stays natural language) is
 *  what lets the creator be a conversation: the model asks/answers in text and emits
 *  code ONLY through this tool, so the two channels never bleed into each other. */
export const WRITE_WIDGET_TOOL: ToolDef = {
  name: 'write_widget',
  description:
    'DEPRECATED alias for write_file with path "index.js": replaces the ENTIRE entry module ' +
    'with the COMPLETE ES module source you pass (never a diff or a fragment). The widget\'s ' +
    'other files are kept as they are. Prefer edit_file for a change and write_file for a ' +
    'new module — this re-sends the whole program and past a certain size no longer fits ' +
    'in a turn. Put NO widget code in your chat text. After it runs, tell the user in one ' +
    'or two sentences what you built.',
  input_schema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'The full widget module source (the entire render() module).' }
    },
    required: ['code']
  },
  eager_input_streaming: true
}

// ───────────────────────────── file tools ─────────────────────────────
// The widget is a REPO, so the model edits it a file at a time. This replaces
// write_widget's "pass the COMPLETE module", which made every edit of a large widget cost
// the whole program in output tokens, in the assistant block, in the tool_result echo and
// in the next turn's prompt — deterministically past ~20-40KB of source.
//
// `path` is FIRST in every schema on purpose: models emit keys in schema order, and the
// streaming layer needs the path before the content to open the right file.
//
// Results and validation live in ~/codegen/repoDraft, shared by all three executors.

export const LIST_FILES_TOOL: ToolDef = {
  name: 'list_files',
  description:
    "The widget's files, with sizes, exports and cross-file imports. Start here when you do "
    + 'not already know the layout.',
  input_schema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Optional subtree, e.g. "lib".' } }
  }
}

export const READ_FILE_TOOL: ToolDef = {
  name: 'read_file',
  description:
    'Read one file. Always read a file before editing it — an edit is anchored on exact text, '
    + 'including indentation.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File to read, e.g. "lib/format.js".' },
      offset: { type: 'number', description: 'First line to return (0-based). Use the offset a truncated read reports.' },
      limit: { type: 'number', description: 'How many lines to return.' }
    },
    required: ['path']
  }
}

export const WRITE_FILE_TOOL: ToolDef = {
  name: 'write_file',
  description:
    'Create a new file, or replace one wholesale. Use this for a NEW module and when a file '
    + 'changes so much that editing it piecemeal makes no sense; use edit_file for anything '
    + 'smaller. index.js is the entry point and must export render(ctx). Remember to import a '
    + 'new file from wherever it is used — a module nothing imports never runs.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path, e.g. "lib/format.js".' },
      content: { type: 'string', description: "The file's complete new contents." }
    },
    required: ['path', 'content']
  },
  eager_input_streaming: true
}

export const EDIT_FILE_TOOL: ToolDef = {
  name: 'edit_file',
  description:
    'Change part of a file by replacing an exact string. `old_string` must appear EXACTLY '
    + 'once — copy it verbatim from a read, whitespace and all — or the call fails and nothing '
    + 'changes. Include a line or two of surrounding context to make it unique. This is the '
    + 'cheapest way to change a widget: prefer it over rewriting a file.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File to edit.' },
      old_string: { type: 'string', description: 'Exact text to replace, unique within the file.' },
      new_string: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring uniqueness (e.g. renaming a symbol).' }
    },
    required: ['path', 'old_string', 'new_string']
  },
  eager_input_streaming: true
}

export const DELETE_FILE_TOOL: ToolDef = {
  name: 'delete_file',
  description: 'Remove a file. Fix anything that imported it in the same turn. index.js cannot be deleted.',
  input_schema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'File to delete.' } },
    required: ['path']
  }
}

export const MOVE_FILE_TOOL: ToolDef = {
  name: 'move_file',
  description: 'Rename or move a file. Imports pointing at it are rewritten for you. index.js cannot be moved.',
  input_schema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Current path.' },
      to: { type: 'string', description: 'New path.' }
    },
    required: ['from', 'to']
  }
}

export const REPO_TOOLS: ToolDef[] = [
  LIST_FILES_TOOL,
  READ_FILE_TOOL,
  WRITE_FILE_TOOL,
  EDIT_FILE_TOOL,
  DELETE_FILE_TOOL,
  MOVE_FILE_TOOL
]

// ───────────────────────── planning + delegation tools ─────────────────────────
// Both are handled INSIDE the loop (like write_api_spec), never by an executor, so the
// three executors cannot drift. They sit in the static chat toolset — not armed per
// call — because the prewarm routes send WIDGET_CHAT_TOOLS too, and the tools array is
// part of the cache prefix: arming them per call would put the warm-up and the turn
// on different prefixes.

/** The model's todo list for the turn (Claude Code's TodoWrite): replaced whole on
 *  every call, rendered as a live checklist in the transcript. */
export const SET_TODOS_TOOL: ToolDef = {
  name: 'set_todos',
  description:
    'Replace your todo list for this turn (the whole list, every call). Call it before the first '
    + 'file tool on any request needing 3+ steps, with 3–7 short items, then again only when an '
    + "item's status changes. The user sees it as a live checklist, so never repeat it in prose.",
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 10,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'One step, imperative, under 80 characters.' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] }
          },
          required: ['text', 'status']
        }
      }
    },
    required: ['items']
  }
}

/** Delegation (Claude Code's Task): a nested loop with the SAME cached prefix, a role
 *  brief as its only message, a tool whitelist, its own time box and a share of the
 *  turn's round budget. See runSubagent. */
export const RUN_AGENT_TOOL: ToolDef = {
  name: 'run_agent',
  description:
    'Delegate a self-contained task to an agent that shares your context (contract, tools) but '
    + "sees none of this conversation. role 'research': find AND verify a data source or API "
    + "shape; returns ENDPOINT / VERIFIED SHAPE / GOTCHAS / UNRESOLVED. role 'review': read the "
    + "current files and report defects as numbered findings, or NO ISSUES. role 'build': WRITE "
    + 'the files listed in `files` (only those) — for a large widget, split the work into modules '
    + 'and run several build agents in ONE message so they write in parallel; give each the exact '
    + 'exports/signatures it must implement and the shared data shapes, then wire their modules '
    + "together yourself. Put everything the agent needs in task (venue, URL, file names, the user's "
    + 'words, interfaces). Calls in one message run in parallel. Per turn: up to 3 research/review '
    + `agents and up to 8 build agents — ${TURBO_MAX_AGENTS} build and 6 research/review when the user turned on Turbo, `
    + 'none when the turn says Turbo is off.',
  input_schema: {
    type: 'object',
    properties: {
      role: { type: 'string', enum: ['research', 'review', 'build'] },
      task: {
        type: 'string',
        description: 'Everything the agent needs, self-contained. Under 2000 characters (6000 for build: include the interface contract).'
      },
      files: {
        type: 'array',
        maxItems: 8,
        items: { type: 'string' },
        description: "role 'build' only: the files this agent owns and writes (e.g. lib/chart.js; a folder ending in / owns everything in it). No two agents may own the same file."
      }
    },
    required: ['role', 'task']
  }
}

/**
 * A TEAM in one call: every entry is a run_agent, and they all start at once.
 *
 * Parallelism used to depend on the model putting several run_agent calls in ONE message
 * — and in a live build it did not: it said "launching all four agents in one shot", then
 * emitted one run_agent per message, so four modules were written one after another. One
 * tool call that carries the whole team makes parallel structural instead of hoped-for.
 */
export const RUN_AGENTS_TOOL: ToolDef = {
  name: 'run_agents',
  description:
    'Launch a TEAM of agents that run IN PARALLEL, in one call — the way to build a large widget: '
    + "one entry per module, each a build agent with the `files` it alone owns (or a research/review "
    + 'agent). Same fields and rules as run_agent. Every agent starts at once and you get all the '
    + 'reports back together, so the team takes as long as its slowest member. Use this — not one '
    + 'run_agent per message — whenever 2+ agents can work at the same time.',
  input_schema: {
    type: 'object',
    properties: {
      agents: {
        type: 'array',
        minItems: 1,
        maxItems: TURBO_MAX_AGENTS,
        items: {
          type: 'object',
          properties: {
            role: { type: 'string', enum: ['research', 'review', 'build'] },
            task: { type: 'string', description: 'Everything this agent needs, self-contained (for build: the exact exports/signatures and shared data shapes).' },
            files: { type: 'array', maxItems: 8, items: { type: 'string' }, description: "build only: the files this agent alone owns and writes." }
          },
          required: ['role', 'task']
        }
      }
    },
    required: ['agents']
  }
}

/** Research/review subagents one turn may spawn. */
export const MAX_SUBAGENTS_PER_TURN = 3
/** Model rounds the turn's subagents may spend between them, on top of the parent's
 *  maxRounds + 1 repair round. The credit gate reserves the same number (route + sweep). */
export const SUBAGENT_ROUND_BUDGET = 10
/** BUILD agents running AT ONCE in one turn — the crew width (~/crew MAX_CREW). */
export const MAX_BUILD_AGENTS_PER_TURN = 8
/** BUILD agents one turn may start in total (all slices together): twice the width, so a
 *  module whose agent failed can be re-delegated instead of the slot being gone for good.
 *  The shared round pool (BUILD_AGENT_ROUND_BUDGET) stays the real spend limit. */
export const MAX_BUILD_AGENTS_LIFETIME = 16
/** Model rounds the turn's build agents may spend between them — their own pool, so a
 *  team of writers can never eat the builder's integration rounds (or the other way). */
export const BUILD_AGENT_ROUND_BUDGET = MAX_BUILD_AGENTS_PER_TURN * SUBAGENT_MAX_ROUNDS.build
/** The builder's own rounds for a chat turn. Large builds take many — plan, delegate,
 *  integrate, review, fix — and a durable build spreads them over as many slices as it
 *  needs (see LoopCheckpoint), so this bounds a runaway, not a big request. Each build
 *  agent has its own rounds on top (BUILD_AGENT_ROUND_BUDGET). */
export const CHAT_MAX_ROUNDS = 100
/** With this many builder rounds left, the builder is told so — while it can still use
 *  them to finish what the user asked, instead of the turn simply running out. */
const ROUNDS_LEFT_NOTICE = 4
/** The builder rounds ONE slice's credit hold is sized for (route + sweep). A slice that
 *  spends its hold hands over to the next, which reserves again — so this sizes a hold,
 *  never a build. */
export const CHAT_SLICE_ROUNDS = 12
/** Rounds the parent always keeps for itself (its answer + the verifier's repair). */
const PARENT_RESERVE = 2
/** Wall-clock box per child; research probes real endpoints, review only reads, build
 *  writes whole modules. */
const SUBAGENT_TIMEOUT_MS: Record<SubagentRole, number> = { research: 100_000, review: 60_000, build: 6 * 60_000 }
/** No child starts with less than this left in the turn: it would time out, then the
 *  route's timeout would requeue the WHOLE turn to the sweep and spend it all again. */
const MIN_SUBAGENT_TIME_MS = 120_000
/** Safety margin kept between a child's time box and the turn's deadline. */
const SUBAGENT_DEADLINE_MARGIN_MS = 15_000
/** A parent whose output budget was capped this low by the credit gate runs alone. */
const SUBAGENT_MIN_PARENT_MAX_TOKENS = 16_000
const SUBAGENT_MAX_TOKENS = 8_000
/** A build agent writes modules: it needs a real output budget (capped by the parent's). */
const BUILD_AGENT_MAX_TOKENS = 32_000
const SUBAGENT_RESULT_MAX_CHARS = 4_000
const SUBAGENT_SUMMARY_MAX_CHARS = 1_500
const SUBAGENT_TITLE_MAX_CHARS = 80
/** How long the rest of a planned team waits for its first agent's first stream event. A
 *  cache entry becomes readable only once a response begins, so agents started together would
 *  each write the whole large prefix and read none of it; this is the backstop for a first
 *  agent that never gets going. */
const TEAM_STAGGER_MAX_MS = 12_000
/** A planned team needs at least this much output per agent, or it would be cut off mid-file:
 *  below it the turn stays with the builder alone. */
const MIN_TEAM_OUTPUT_PER_AGENT = 8_000
/** Model calls one repair may take. The repair is often a read then a write, and a turn that
 *  ended on unread tool results would have repaired nothing. */
const MAX_REPAIR_CALLS = 3
/** A lane's current line reaches the board at most this often. */
const CODE_TICK_MS = 250
const CODE_LINE_MAX_CHARS = 200

/** Chat-mode toolset: read references and probe endpoints on demand, AND edit the widget's
 *  files through tools, so prose and code stay on separate channels. */
export const WIDGET_CHAT_TOOLS: ToolDef[] = [
  ...WIDGET_DOC_TOOLS,
  PROBE_URL_TOOL,
  SEARCH_PUBLIC_APIS_TOOL,
  ...REPO_TOOLS,
  SET_TODOS_TOOL,
  RUN_AGENT_TOOL,
  RUN_AGENTS_TOOL,
  RUN_JS_TOOL,
  PLOT_DATA_TOOL,
  // Kept, and kept LAST, as a deprecated alias that writes the entry file. The
  // widgets:build sweep replays payloads recorded before the file tools existed, and a
  // model with a strong prior may still reach for it; both must keep working.
  WRITE_WIDGET_TOOL
]

/** An Anthropic server tool spec (executed by Anthropic, not by our executor). */
export interface ServerToolSpec {
  type: string
  name: string
  [k: string]: unknown
}

/** Anthropic's native web search — lets the creator look up current API details,
 *  symbol formats or examples while building. Runs server-side and bills to whoever
 *  holds the key (the user's own in BYOK, the deployment's in platform mode). Gated
 *  behind the composer's web-search toggle.
 *
 *  `allowed_callers: ['direct']` is REQUIRED: from `_20260209` the default caller is
 *  Anthropic's code-execution container (dynamic filtering), which the models without
 *  programmatic tool calling (Haiku 4.5) reject with a hard 400 for the whole request.
 *  Direct invocation also keeps the request ZDR-eligible. */
export const WEB_SEARCH_TOOL: ServerToolSpec = { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }

/** One web-search result surfaced in the recorded action list. */
export interface WidgetSearchResult {
  title: string
  url: string
}

/**
 * One step of the live write_widget stream: open a module (`replace`) or extend the
 * one already open (`append`).
 *
 * This is a patch and not a snapshot for a reason that was costing whole builds. The
 * SDK's `inputJson` event hands back the ENTIRE accumulated tool input on every
 * `input_json_delta` — so forwarding `snapshot.code` re-sent the whole module on every
 * chunk, and the bytes crossing the wire grew as the SQUARE of the module's size. A
 * 45 KB module streams in ~2500 deltas: ~56 MB of JSON-escaped, TextEncoder-ed,
 * enqueued text for 45 KB of code. On a Worker that is minutes of CPU and buffered
 * memory, which is exactly what "nothing for two minutes, then the whole widget at
 * once" looks like from the browser — the code was not arriving late, it was arriving
 * in a flood the connection could not carry. Small widgets stayed under the knee of
 * the curve, which is why this only ever bit an already-large widget.
 *
 * Patches make the stream linear: 45 KB of code costs 45 KB on the wire.
 *
 * `path` names the file a `replace` opens (write_file); absent for write_widget.
 */
export type WidgetCodePatch = { replace: string; path?: string } | { append: string }

/**
 * Coalesce appends until this many characters are pending — or WIDGET_CODE_FLUSH_MS
 * has passed, whichever comes first.
 *
 * The deltas land far faster than a frame (the consumer re-renders on a 90 ms
 * throttle), so one record per SDK event is ~2500 records nobody can see the
 * difference between. But 512 characters is ~10 lines, which at model speed is
 * 1-2 s between updates: size alone made the stage lurch in lumps. The time bound
 * keeps it moving line by line and still caps the record rate.
 */
const WIDGET_CODE_CHUNK_CHARS = 512
const WIDGET_CODE_FLUSH_MS = 60

/**
 * One turn of a chat conversation on the wire. `content` is plain text for every
 * turn the user typed on its own; a turn that carries attachments sends the
 * Anthropic content-block list instead (image / document blocks before the text),
 * which is passed through untouched by the loop, the transport and the proxy —
 * hence `unknown[]` rather than a re-declaration of the SDK's block union.
 */
export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string | unknown[]
}

// Minimal structural views of the Anthropic SDK surface the loop touches, so the
// same code runs against the browser client and the server client with no SDK
// import or version coupling.
interface ContentBlock {
  type: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  /** web_search_tool_result: the id of the server_tool_use it answers. */
  tool_use_id?: string
  /** web_search_tool_result content (array of results, or an error object). */
  content?: unknown
  [k: string]: unknown
}
interface MessageStreamLike {
  on(event: 'text', cb: (delta: string) => void): unknown
  on(event: 'thinking', cb: (delta: string, snapshot: string) => void): unknown
  /** Raw SSE events — each tool block's input JSON as it streams. */
  on(event: 'streamEvent', cb: (event: {
    type: string
    index?: number
    content_block?: { type: string; name?: string }
    delta?: { type: string; partial_json?: string }
  }) => void): unknown
  finalMessage(): Promise<{ content?: ContentBlock[]; usage?: unknown; stop_reason?: string | null }>
}
interface MessageParam {
  role: 'user' | 'assistant'
  content: unknown
}
export interface AnthropicLike {
  messages: {
    stream(args: Record<string, unknown>, options?: { signal?: AbortSignal; maxRetries?: number }): MessageStreamLike
  }
  /** The beta surface — fast mode (`speed`) is only accepted there. */
  beta?: {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }): MessageStreamLike
    }
  }
}

export interface WidgetToolLoopOptions {
  client: AnthropicLike
  model: string
  maxTokens: number
  thinking?: boolean
  /** Anthropic output effort (output_config.effort) — 'high' for the deep-think
   *  toggle; omit for the model default. */
  effort?: string
  /** 'fast' runs the turn at fast output speed (fast mode — see FAST_CODEGEN_MODEL). */
  speed?: 'fast'
  /**
   * How many agents this turn may run (the composer's Turbo button — see ~/codegen/teamMode):
   * 'solo' refuses every delegation and skips the planned team, 'turbo' widens the team to
   * TURBO_MAX_AGENTS, absent keeps the original width. The builder is told which, in a note
   * on the current user turn, so its plan matches what the loop will allow.
   */
  team?: TeamMode
  /** Anthropic server tools (web_search) merged into the request alongside the
   *  client tools. Executed by Anthropic; results ride back in the message content. */
  serverTools?: ServerToolSpec[]
  system: string
  /** The fully-built user message (capability cards, briefs, doc index, request).
   *  Ignored when `history` is supplied. */
  userContent: string
  /** Full prior conversation to seed the loop with (chat mode). When present it
   *  REPLACES the single `userContent` user message — the last entry is the current
   *  user turn (already built with its context, and carrying content blocks when the
   *  user attached files). */
  history?: ChatTurn[]
  /** Tools to expose; pass [] to run a plain single-turn generation. */
  tools: ToolDef[]
  /** Resolve a tool call to the result fed back to the model: a string, or a ToolExecution
   *  carrying `ok` and structured `meta` for the transcript row. `ctx.agent` names the
   *  subagent lane calling (absent = the builder), so a draft can scope its reads. */
  executeTool: (name: string, input: Record<string, unknown>, ctx?: ToolCallContext) => Promise<string | ToolExecution>
  /** Plan mode: this turn plans and changes nothing — the write tools (and write_api_spec)
   *  are refused with a steer; reads, probes, docs, search and delegation still run. */
  plan?: boolean
  /** Arms run_agent (chat mode). `deadlineAt` is the turn's hard end (epoch ms): no child
   *  starts without MIN_SUBAGENT_TIME_MS left, and every child's box is clamped to it.
   *  Absent = delegation is off for this run (one-shot mode, the sweep's re-runs). */
  agents?: {
    deadlineAt: number
    budget?: RoundBudget
    /** Output tokens the turn can still pay for, across every lane (the credit hold). A
     *  child's max_tokens is clamped to it, so a team of agents cannot outspend the hold. */
    outputLeft?: () => number
    /** The owner's per-lane Stop (see ~/crew/crewStops): aborting it ends that lane only,
     *  which reports what it wrote; the rest of the team carries on. */
    stopSignal?: (laneId: string) => AbortSignal | undefined
  }
  /**
   * The FRONT DOOR (see turnPlanner): acknowledge the turn at once and, on a widget with no
   * code yet, maybe start a planned team. Armed by the caller, and only for Anthropic models.
   * Skipped on a resumed slice, in plan mode, on a tight budget and when the turn carries
   * attachments, which the small call would not see.
   */
  planner?: {
    userText: string
    files: readonly WidgetFile[]
    greenfield: boolean
    /** What this turn is billed under (Turbo differs from `model`). */
    billingModel: string
  }
  /** A delta of the front door's acknowledgement. Never the builder's text channel. */
  onAck?: (delta: string) => void
  /** A planned team was accepted, before its agents start. */
  onPlan?: (plan: PlanActivity) => void
  /** Records where the turn's time goes. */
  timer?: TurnTimer
  /** A subagent's live log line (its prose, reasoning, round boundaries, file opens) — for
   *  its task card. Never routed to the builder's onDelta / onThinking. */
  onAgentLog?: (e: AgentLogActivity) => void
  /**
   * Any raw stream event at all — a token, a reasoning delta, a chunk of a tool call's input
   * JSON, the API's own pings — from the builder or any subagent (children inherit it). The
   * caller's STALL watchdog keys on this: a round busy writing a large tool call (eight
   * detailed agent specs, measured live at several minutes) streams nothing else, and must
   * never be mistaken for a stuck one.
   */
  onActivity?: () => void
  /**
   * DURABLE SLICING (the server executors). A long build is not one request: it runs as
   * slices, each in a fresh worker with a fresh clock, resuming from a checkpoint — so a
   * build of any size finishes instead of hitting a wall-clock limit.
   *
   * `onCheckpoint` fires after every completed round with everything needed to resume;
   * `shouldYield` is asked before each new round (never before the slice's first): true →
   * the loop throws LoopYield carrying the checkpoint, and the caller hands the turn to the
   * next slice. `resume` seeds the loop from a previous slice's checkpoint.
   */
  slice?: {
    resume?: LoopCheckpoint
    onCheckpoint?: (cp: LoopCheckpoint) => void
    shouldYield?: () => boolean
  }
  /** The VERIFIER agent (chat mode): as soon as write_widget lands, lint the module
   *  and probe its unverified ctx.data.http() endpoints — concurrently with the
   *  model writing its prose — then spend up to `maxRepairRounds` automatic extra
   *  rounds fixing what was found, still inside this same turn. The verifier's own
   *  probes run through `executeTool('probe_url', …)`, so all three executors serve
   *  it identically. It never rejects a build: an internal failure verifies clean. */
  verify?: {
    /** Static check of the written module (e.g. lintWidgetCode); [] when clean. `files`
     *  is the whole tree when the executor has one, so cross-file imports can be checked. */
    lint?: (code: string, files?: WidgetFile[]) => string[]
    /** Extra repair rounds the verifier may spend (default 1). */
    maxRepairRounds?: number
    /**
     * The tree as the executor's draft now stands (entry + every file), or null before
     * anything was written. Read after each tool round: a change in the tree — from ANY
     * file tool, not only write_widget — is what arms the verifier. Without it the loop
     * can only see write_widget's input, and a build made with write_file / edit_file
     * shipped with no lint, no probes and no repair round at all.
     */
    snapshot?: () => { code: string; files: WidgetFile[] } | null
    /**
     * Check a tree with a backend for real, without touching what is deployed (see
     * preflightBackend), once its lint and probes are clean. Issues buy the same repair
     * rounds. A check that could not run is clean: it never blocks a build.
     */
    preflight?: (files: WidgetFile[]) => Promise<string[]>
  }
  /** A concurrent build agent (the verifier) changed state — for the agent lanes
   *  the builder tab renders alongside the main activity feed. */
  onAgent?: (ev: AgentActivity) => void
  /** Each text delta of the CURRENT assistant turn, streamed live. */
  onDelta: (delta: string) => void
  /** Each summarized-thinking delta, so the UI can show live reasoning instead of a
   *  blank pause. Only fires when thinking is enabled (adaptive + summarized). */
  onThinking?: (delta: string) => void
  /** A coarse phase transition (thinking / reading-docs / writing / repairing). */
  onPhase?: (phase: ActivityLoopPhase) => void
  /**
   * The model declared the widget's HTTP API (write_api_spec).
   *
   * Providing this is what ARMS the tool: a build that cannot persist a spec must
   * not advertise the ability to write one, or the model spends a round on
   * something that is then silently dropped. See ~/codegen/apiSpecTool.
   */
  onApiSpec?: (spec: WidgetApiSpec) => void
  /** A tool call is about to run (before executeTool). `id` is the tool_use id (synthetic
   *  for the verifier's probes); `agent` attributes it to a concurrent lane — 'verifier' or a
   *  subagent's tool_use id; absent = the main builder. */
  onToolStart?: (info: { id?: string; name: string; input: Record<string, unknown>; agent?: string }) => void
  /** A tool call finished (after executeTool resolves/throws, or a refusal): whether it
   *  succeeded, what the model was told, structured meta for the row, and how long it took. */
  onToolEnd?: (info: {
    id?: string
    name: string
    input: Record<string, unknown>
    ok: boolean
    result: string
    meta?: WidgetToolMeta
    ms: number
    agent?: string
  }) => void
  /** The model replaced its todo list (set_todos) — the whole list, every time. */
  onTodo?: (items: WidgetTodoItem[]) => void
  /** The model drew a chart inline (plot_data) — validated and capped. */
  onPlot?: (spec: PlotSpec) => void
  /** The model kicked off a web_search server-tool call (query known). */
  onSearchStart?: (info: { toolUseId: string; query?: string; agent?: string }) => void
  /** A web_search returned (or errored) — results for the recorded action list. */
  onSearchResult?: (info: { toolUseId: string; results: WidgetSearchResult[]; error?: string; agent?: string }) => void
  /** Incremental write_file / write_widget tool input as the model streams the source
   *  (chat mode). See WidgetCodePatch: `replace` opens a file, `append` extends
   *  it. NEVER the whole snapshot per event — that was quadratic (see below). */
  onWidgetCodeDelta?: (patch: WidgetCodePatch) => void
  /** Fired when a new assistant turn begins (after the first), so the consumer can
   *  reset its display — the final, code-bearing turn replaces the previous one. */
  onTurnBoundary?: () => void
  /** Fired after each completed assistant turn with THAT TURN's token usage (tool
   *  turns included — they're billed too). The caller accumulates; turns whose
   *  response carries no usage (fakes/partials) report nothing. */
  onUsage?: (turnUsage: TokenUsage, info: { round: number; agent?: string }) => void
  /** Hard cap on assistant turns (tool round-trips + 1). */
  maxRounds?: number
  /** Aborts the in-flight generation — wired by the server route to a client
   *  disconnect (ReadableStream.cancel) or an overall timeout, so an abandoned or
   *  stalled run stops spending tokens. */
  signal?: AbortSignal
}

/**
 * The model rounds one turn may spend, shared between the builder and its subagents.
 * The parent takes one per model call; a child takes one too but must leave
 * PARENT_RESERVE behind, so a research agent can never consume the parent's answer
 * round or the verifier's repair round.
 */
export interface RoundBudget {
  /** Claim one round; false when none is left past `reserve`. */
  take(reserve?: number): boolean
  readonly remaining: number
}

export function createRoundBudget(total: number): RoundBudget {
  let remaining = Math.max(0, Math.floor(total))
  return {
    take(reserve = 0) {
      if (remaining - reserve <= 0) return false
      remaining--
      return true
    },
    get remaining() {
      return remaining
    }
  }
}

/** A refusal for a tool the current lane may not call, or null to proceed. */
type ToolPolicy = (name: string, input: Record<string, unknown>) => string | null

/**
 * Everything a later slice needs to carry a chat turn on exactly where this one stopped.
 *
 * `tail` is the conversation AFTER the seeded history — every completed round's assistant
 * content (thinking blocks with their signatures, tool_use blocks) and tool results, the
 * same bytes the next request would have sent. The history itself is not repeated: the
 * caller stores it once (the job payload) and the resumed loop re-seeds from it, which keeps
 * a checkpoint small and the cached prefix byte-identical across slices.
 */
export interface LoopCheckpoint {
  v: 1
  tail: MessageParam[]
  /** Main-loop rounds already run (the next slice continues the count toward maxRounds). */
  rounds: number
  /** Model calls numbered so far (usage rows keep counting). */
  roundNo: number
  /** The shared research/review/builder round budget left. */
  budget: number
  /** The build agents' round pool left. */
  buildBudget: number
  spawned: number
  spawnedBuild: number
  lastTodos: string | null
  lastTurnText: string
  probed: string[]
  thoughtBefore: boolean
  /** A planned team still running when this was written. A resume hands the builder its
   *  reports and what is unfinished; it never re-plans or re-runs a finished agent. */
  team?: TeamState
  /** Files this turn has written so far (the builder's and its build agents'), for the
   *  end-of-turn split pass (see ~/codegen/granularity). Absent on older checkpoints. */
  touched?: string[]
  /** Text added to the last user message on resume (e.g. "this step was cut off — the files
   *  now stand as …"). Consumed once. */
  note?: string
}

/** Thrown by runWidgetToolLoop when `slice.shouldYield` asks it to stop: not a failure —
 *  the turn continues in the next slice from `checkpoint`. */
export class LoopYield extends Error {
  constructor(public readonly checkpoint: LoopCheckpoint) {
    super('widget build slice yielded')
    this.name = 'LoopYield'
  }
}

/** Add `note` to the end of the conversation's last user message (string or blocks). A
 *  trailing assistant message (a pause_turn resume) is left alone. Pure — returns a copy. */
export function appendResumeNote(messages: MessageParam[], note: string): MessageParam[] {
  const text = note.trim()
  if (!text || !messages.length) return messages
  const last = messages[messages.length - 1]!
  if (last.role !== 'user') return messages
  const content: unknown[] = typeof last.content === 'string'
    ? [{ type: 'text', text: last.content }]
    : Array.isArray(last.content) ? [...last.content] : [last.content]
  content.push({ type: 'text', text })
  return [...messages.slice(0, -1), { ...last, content }]
}

const WRITE_TOOL_NAMES = new Set(['write_file', 'edit_file', 'delete_file', 'move_file', 'write_widget', 'write_api_spec'])

/** Plan mode: nothing that changes the widget. */
function planModePolicy(name: string, _input?: Record<string, unknown>): string | null {
  return WRITE_TOOL_NAMES.has(name)
    ? 'Plan mode: this turn plans and does not change files. Put this change in set_todos and the approach; the user will answer "Build it" to run it.'
    : null
}

/** A subagent lane: its role's whitelist, never delegation or todos — and for a build
 *  agent, writes only inside the files it owns. */
function rolePolicy(role: SubagentRole, owned: readonly string[] = []): ToolPolicy {
  const allowed = SUBAGENT_TOOLS[role]
  return (name, input) => {
    if (name === 'run_agent' || name === 'run_agents') return 'Agents cannot delegate. Finish your own task and report.'
    if (!allowed.includes(name)) {
      return `Tool '${name}' is not available to the ${role} agent. Use only: ${allowed.join(', ')}. If you already have what you need, reply with your report now.`
    }
    if (role === 'build' && (name === 'write_file' || name === 'edit_file')) {
      const path = typeof input.path === 'string' ? input.path : ''
      if (!ownedPath(owned, path)) {
        return `You do not own ${path || 'that file'} — another agent or the builder does. You may write only: ${owned.join(', ')}. Note what you need from ${path || 'it'} in your report instead.`
      }
    }
    return null
  }
}

/** Coerce an executor's answer into the structured form — with text a durable checkpoint can
 *  store. A NUL or a half emoji (from a binary body, or a .slice() through a surrogate pair)
 *  is legal in a JS string and refused by Postgres jsonb, and a tool result lives on in the
 *  checkpoint's tail: one such character made every later checkpoint write of the build fail.
 *  Repaired HERE, before the model sees it, so what a resume replays is exactly what was sent. */
function normalizeToolResult(out: string | ToolExecution): ToolExecution {
  const exec = typeof out === 'string' ? { content: out } : out
  const content = pgSafeText(exec.content)
  return content === exec.content ? exec : { ...exec, content }
}

/** set_todos input → a clean list, or null when the shape is wrong. */
function normalizeTodos(input: Record<string, unknown>): WidgetTodoItem[] | null {
  const raw = input.items
  if (!Array.isArray(raw) || !raw.length) return null
  const items: WidgetTodoItem[] = []
  for (const it of raw.slice(0, 10)) {
    const o = (it ?? {}) as { text?: unknown; status?: unknown }
    const text = typeof o.text === 'string' ? o.text.trim() : ''
    const status = o.status === 'in_progress' || o.status === 'done' ? o.status : o.status === 'pending' ? 'pending' : null
    if (!text || !status) return null
    items.push({ text, status })
  }
  return items.length ? items : null
}

/** What runWidgetToolLoop knows about itself when it runs as a subagent. */
interface LoopInternals {
  depth: number
  budget: RoundBudget
  policy: ToolPolicy | null
  /** Rounds this lane must leave in `budget` (PARENT_RESERVE for a shared pool, 0 for a
   *  lane with a pool of its own). */
  reserve?: number
  /** The builder offered write_api_spec. A lane may never call it (its role policy refuses),
   *  but must still OFFER it: the tool list is part of the cached prefix, so a lane with a
   *  different list would miss the builder's cache entry and write its own. */
  apiSpecOffered?: boolean
}

/** How a lane is started, for what only the loop may decide. Never read from a tool input:
 *  a model must not be able to claim another team or supply another contract. */
interface LaneLaunch {
  team?: string
  title?: string
  contract?: string
  /** The lane is on a board (a run_agents team): a refusal must show on it as failed. */
  visible?: boolean
  /** Wait for this before starting (a planned team's stagger). */
  gate?: Promise<void>
  /** The lane's first stream event: opens the gate for the rest of its team. */
  onFirstByte?: () => void
}

/** The last non-empty line of a code tail, bounded. */
function lastCodeLine(tail: string): string {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (line) return line.slice(0, CODE_LINE_MAX_CHARS)
  }
  return ''
}

/** The turn carries files the front door's small call would not see. */
function hasAttachments(history: readonly ChatTurn[] | undefined): boolean {
  const last = history?.[history.length - 1]
  return Array.isArray(last?.content) && last.content.some((b) => (b as { type?: string })?.type !== 'text')
}

/**
 * Incrementally decode one top-level string field of a tool input from its raw,
 * still-streaming JSON. Call with the block's whole raw JSON so far; returns the value
 * decoded so far (null until the key appears). Each character is scanned once, so a
 * 45KB module costs 45KB of work however many deltas carry it. An escape cut at a
 * chunk boundary ("\" or a partial "\uXXXX") waits for the next delta.
 */
export function jsonStringReader(key: string): (raw: string) => string | null {
  const field = new RegExp(`[{,]\\s*"${key}"\\s*:\\s*"`)
  let pos = -1
  let text = ''
  let closed = false
  return (raw) => {
    if (pos < 0) {
      const m = field.exec(raw)
      if (!m) return null
      pos = m.index + m[0].length
    }
    let end = pos
    while (!closed && end < raw.length) {
      const c = raw[end]
      if (c === '"') { closed = true; break }
      if (c !== '\\') { end++; continue }
      const len = raw[end + 1] === 'u' ? 6 : 2
      if (end + len > raw.length) break
      end += len
    }
    if (end > pos) {
      // Malformed (a raw control character): stop streaming; invalidToolInput refuses it.
      try { text += JSON.parse(`"${raw.slice(pos, end)}"`) } catch { closed = true }
      pos = end
    }
    return text
  }
}

/**
 * The error a tool_use input earns when the API did not validate it (an
 * eager_input_streaming tool), or null when it is sound.
 *
 * The SDK accumulates tool input with a TOLERANT partial-JSON parser, so malformed
 * input — an unescaped quote inside a module — comes back as a silently TRUNCATED
 * string rather than an error, and running it commits half a file. So: strict-parse the
 * raw JSON the stream carried, then check the schema's required and typed fields.
 * The answer is the INVALID_JSON shape the API docs prescribe, so the model retries.
 */
export function invalidToolInput(def: ToolDef | undefined, input: unknown, raw: string | undefined): string | null {
  if (!def?.eager_input_streaming) return null
  const invalid = () => JSON.stringify({ INVALID_JSON: raw ?? JSON.stringify(input ?? null) })
  let parsed = input
  if (raw !== undefined) {
    try { parsed = JSON.parse(raw) } catch { return invalid() }
  }
  if (!parsed || typeof parsed !== 'object') return invalid()
  const fields = parsed as Record<string, unknown>
  const props = def.input_schema.properties as Record<string, { type?: string }>
  if ((def.input_schema.required ?? []).some((k) => !(k in fields))) return invalid()
  // The schemas here only use string/boolean/number, which are typeof names as-is.
  if (Object.entries(fields).some(([k, v]) => props[k]?.type && typeof v !== props[k]!.type)) return invalid()
  return null
}

/** Parse a web_search_tool_result block's content into a flat result list (mirrors
 *  the Copilot loop's parser — the wire shape is identical). */
function parseSearchResults(block: ContentBlock): { results: WidgetSearchResult[]; error?: string } {
  const content = block.content
  if (content && !Array.isArray(content) && typeof content === 'object') {
    const err = (content as Record<string, unknown>).error_code
    if (err) return { results: [], error: String(err) }
  }
  const items = Array.isArray(content) ? content : []
  const results: WidgetSearchResult[] = []
  for (const it of items) {
    if (it && typeof it === 'object') {
      const r = it as Record<string, unknown>
      if (r.type === 'web_search_result' && typeof r.url === 'string') {
        results.push({ title: typeof r.title === 'string' ? r.title : r.url, url: r.url })
      }
    }
  }
  return { results }
}

/**
 * Mark the last content block of the last message with an ephemeral cache breakpoint,
 * returning a NEW array — `messages` itself is left untouched so later `.push()`es
 * aren't tainted by a marker that belongs to this one request.
 *
 * Only the system prompt was cached before this (see cachedSystem in config.ts), so
 * every round of every tool loop — and every retry of the same turn — re-sent and
 * re-billed the ENTIRE growing conversation at full price and full latency. A
 * breakpoint here lets round 2+ of this turn's loop reuse round 1's already-processed
 * prefix, and lets the next chat turn reuse this one's cache (within the ~5 min
 * ephemeral TTL) instead of reprocessing the whole thread from scratch.
 */
export function withCacheBreakpoint(messages: MessageParam[]): MessageParam[] {
  if (!messages.length) return messages
  const trimmed = withinBreakpointBudget(messages)
  const last = trimmed[trimmed.length - 1]!
  const blocks: unknown[] =
    typeof last.content === 'string'
      ? [{ type: 'text', text: last.content }]
      : Array.isArray(last.content)
        ? [...last.content]
        : [last.content]
  // Nothing to mark — but still hand back the BUDGETED list, not the original.
  if (!blocks.length) return trimmed
  const lastBlock = blocks[blocks.length - 1] as Record<string, unknown>
  blocks[blocks.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } }
  return [...trimmed.slice(0, -1), { ...last, content: blocks }]
}

/**
 * How many cache breakpoints a message list may carry BEFORE this module adds the
 * tail one.
 *
 * Anthropic allows 4 per request and `cachedSystem` already spends one on the contract,
 * so three are left: the current turn's stable context block (marked by the caller that
 * built it — see buildChatTurnParts), the tail this module adds, and one spare. A
 * request that exceeds the limit is rejected outright, so the budget is enforced here
 * rather than trusted: `messages` arrives over HTTP from the browser, and a turn that
 * 400s because a client sent one marker too many is a turn the user cannot send at all.
 */
const MAX_INBOUND_BREAKPOINTS = 2

/**
 * Drop cache markers past the budget, keeping the EARLIEST — they sit at the front of
 * the prefix, which is exactly the span worth reusing across turns — and NORMALIZE the
 * ones that survive.
 *
 * The normalization is the half that is about money rather than validity. `cache_control`
 * takes an optional `ttl`, and the two values are priced differently on the write: the
 * default 5-minute entry bills at 1.25x input, a `"1h"` entry at 2x. `creditsFor` has one
 * cache-write rate and charges the user 1.25x either way, so a body that arrives from the
 * browser asking for `ttl: "1h"` would spend the OPERATOR's key at the higher rate and
 * bill the difference to nobody. Rewriting every kept marker to the bare ephemeral form
 * makes what we pay match what we charge, whatever the client sent.
 */
function withinBreakpointBudget(messages: MessageParam[]): MessageParam[] {
  let seen = 0
  let trimmedAny = false
  const out = messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    let changed = false
    const blocks = m.content.map((block) => {
      const b = block as Record<string, unknown> | null
      if (!b || typeof b !== 'object' || !b.cache_control) return block
      if (++seen > MAX_INBOUND_BREAKPOINTS) {
        changed = true
        const { cache_control: _dropped, ...rest } = b
        return rest
      }
      const cc = b.cache_control as Record<string, unknown>
      // Already the plain 5-minute form — leave the object identity alone.
      if (cc && cc.type === 'ephemeral' && cc.ttl === undefined) return block
      changed = true
      return { ...b, cache_control: { type: 'ephemeral' } }
    })
    if (!changed) return m
    trimmedAny = true
    return { ...m, content: blocks }
  })
  return trimmedAny ? out : messages
}

/** Surface any web searches performed this turn (server_tool_use start + result
 *  blocks) via the callbacks, de-duping results already emitted. */
function emitSearches(
  content: ContentBlock[],
  emitted: Set<string>,
  opts: Pick<WidgetToolLoopOptions, 'onSearchStart' | 'onSearchResult'>
): void {
  for (const b of content) {
    if (b.type === 'server_tool_use' && b.name === 'web_search' && b.id) {
      const q = (b.input as Record<string, unknown> | undefined)?.query
      opts.onSearchStart?.({ toolUseId: b.id, query: typeof q === 'string' ? q : undefined })
    } else if (b.type === 'web_search_tool_result' && b.tool_use_id && !emitted.has(b.tool_use_id)) {
      emitted.add(b.tool_use_id)
      const parsed = parseSearchResults(b)
      opts.onSearchResult?.({ toolUseId: b.tool_use_id, results: parsed.results, error: parsed.error })
    }
  }
}

/** The reply when the model's safety checks declined the turn and said nothing. */
export const REFUSAL_REPLY = "The model's safety checks declined this request, so nothing was built or changed. If that seems wrong, try describing the widget differently."

/**
 * The fields of a widget turn's request that make up its cache prefix — model,
 * thinking, effort, system and tools — for the turn itself (runWidgetToolLoop) AND for
 * its pre-warm, so the two cannot drift: a pre-warm that differs in one byte here
 * writes a cache entry the turn never reads. Model-aware: Haiku 4.5 takes a fixed
 * thinking budget and rejects `effort`.
 */
export function widgetRequestBase(opts: {
  model: string
  thinking?: boolean
  effort?: string
  speed?: 'fast'
  system: string
  tools: ToolDef[]
  serverTools?: ServerToolSpec[]
  /** Offer write_api_spec (the caller can persist a spec — see apiSpecTool). */
  apiSpec?: boolean
}) {
  const thinking = normalizeThinking(opts.thinking, opts.model)
  // Where thinking cannot be switched off, "reasoning off" means "think as little as
  // possible": effort low, which is also what keeps its first token quick.
  const effort = normalizeEffort(opts.effort ?? (!opts.thinking && isAlwaysThinkingModel(opts.model) ? 'low' : undefined), opts.model)
  const clientTools = opts.apiSpec ? [...opts.tools, WRITE_API_SPEC_TOOL as ToolDef] : opts.tools
  const tools: (ToolDef | ServerToolSpec)[] = opts.serverTools?.length ? [...opts.serverTools, ...clientTools] : clientTools
  // A declined turn is re-run on the fallback model inside the same call, where the model
  // takes it (see serverFallbackParams). Not part of the cache key, but sent on the pre-warm
  // too, so the turn and its pre-warm stay one request shape on one endpoint.
  const fallback = serverFallbackParams(opts.model)
  const betas = [...(opts.speed === 'fast' ? [FAST_MODE_BETA] : []), ...(fallback.betas ?? [])]
  return {
    model: opts.model,
    ...(thinking ? { thinking } : {}),
    ...(effort ? { output_config: { effort } } : {}),
    // Cache the static contract prefix so rounds 2..N of the loop reuse it.
    system: cachedSystem(opts.system),
    ...(tools.length ? { tools } : {}),
    // Fast mode: the beta endpoint only (see widgetMessagesApi). Part of the cache key —
    // a turn at one speed never reads an entry written at the other.
    ...(opts.speed === 'fast' ? { speed: 'fast' as const } : {}),
    ...(fallback.fallbacks ? { fallbacks: fallback.fallbacks } : {}),
    ...(betas.length ? { betas } : {})
  }
}

/** The messages API a request built by widgetRequestBase must go to: the beta one when it
 *  carries `betas` (fast mode, the refusal fallback), which the plain endpoint would reject
 *  as a body field. */
export function widgetMessagesApi<T extends { messages: unknown; beta?: { messages: unknown } }>(
  client: T,
  base: { betas?: string[] }
): T['messages'] {
  if (!base.betas) return client.messages
  if (!client.beta) throw new Error(`This client has no beta messages API, which ${base.betas.join(', ')} requires.`)
  return client.beta.messages as T['messages']
}

/**
 * A pre-warm for a widget chat turn: the turn's own prefix (widgetRequestBase) plus its
 * leading stable context block, with `max_tokens: 0` — the API runs only the prefill,
 * writes the cache at the block's breakpoint and returns; no output is generated or
 * billed. Measured on a ~60k-token prefix: first token 7.1 s cold, 0.9-1.3 s warm.
 * Must be sent non-streaming (the API rejects `max_tokens: 0` with `stream: true`).
 */
export function widgetPrewarmRequest(base: ReturnType<typeof widgetRequestBase>, stable: string) {
  return {
    ...base,
    max_tokens: 0,
    messages: [
      // Byte-identical to the leading block useWidgetChat sends — breakpoint included.
      { role: 'user', content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
      // A placeholder after the breakpoint: read during prefill, never answered.
      { role: 'user', content: 'warmup' }
    ]
  }
}

/**
 * Drive a tool-using generation to completion and return the final turn's text
 * (the widget module source), streaming each turn live via onDelta.
 *
 * The model is instructed to stay SILENT on tool turns (see the contract), so in
 * practice onDelta fires only on the final code turn — the doc-fetching turns emit
 * nothing and there is no flicker. onTurnBoundary resets the consumer's display
 * between turns purely as a safety net: if the model ever does emit stray text on a
 * tool turn, it is wiped before the real code streams, instead of prefixing it.
 *
 * Thinking blocks and tool_use blocks from each assistant turn are echoed back
 * verbatim in the next request, which the API requires when extended thinking and
 * tool use are combined.
 */
export async function runWidgetToolLoop(opts: WidgetToolLoopOptions, internals?: LoopInternals): Promise<string> {
  // Chat mode seeds the loop with the full conversation; one-shot mode with a single
  // built user message. Either way the loop appends assistant/tool turns from here.
  const isChat = Boolean(opts.history?.length)
  // Who this loop is: the builder (depth 0) or a subagent lane. Only the builder slices.
  const depth = internals?.depth ?? 0
  const resume = depth === 0 ? opts.slice?.resume : undefined
  const given: MessageParam[] = isChat
    ? opts.history!.map((m) => ({ role: m.role, content: m.content }))
    : [{ role: 'user', content: opts.userContent }]
  // The turn's agent mode, told to the builder on the CURRENT user turn — after the cached
  // leading block, and the same on every slice, so the prefix and each checkpoint stay stable.
  const teamMode = depth === 0 ? opts.team : undefined
  const modeNote = depth === 0 && isChat ? teamModeNote(teamMode) : null
  const seeded: MessageParam[] = modeNote ? appendResumeNote(given, modeNote) : given
  /** Build agents at once / in total, and research/review agents, for this turn's mode. */
  const agentWidth = buildAgentWidth(teamMode)
  const agentLifetime = buildAgentLifetime(teamMode)
  const researchCap = researchAgentCap(teamMode)
  // A resumed slice continues the SAME conversation: history, then every round the earlier
  // slices completed, then (once) the resume note.
  const historyLen = seeded.length
  let messages: MessageParam[] = resume ? [...seeded, ...resume.tail] : seeded
  // A team was cut off before it could report: the builder takes over from its reports and
  // the file list. Its own message, ahead of the note, so it lands in the next checkpoint's tail.
  if (resume?.team) messages.push({ role: 'user', content: teamHandoff(resume.team) })
  if (resume?.note) messages = appendResumeNote(messages, resume.note)
  const maxRounds = opts.maxRounds ?? 4
  let lastTurnText = resume?.lastTurnText ?? ''
  // The round budget is shared down the tree; the policy is the lane's tool whitelist (or
  // plan mode's).
  const budget = internals?.budget
    ?? opts.agents?.budget
    ?? createRoundBudget(resume ? resume.budget : maxRounds + 1 + SUBAGENT_ROUND_BUDGET)
  const buildBudget = createRoundBudget(resume ? resume.buildBudget : buildAgentRoundBudget(teamMode))
  const reserve = internals?.reserve ?? (depth > 0 ? PARENT_RESERVE : 0)
  const policy: ToolPolicy | null = internals?.policy ?? (opts.plan ? planModePolicy : null)
  const timeLeft = () => (opts.agents?.deadlineAt ?? Number.POSITIVE_INFINITY) - Date.now()
  let roundNo = resume?.roundNo ?? 0
  let spawned = resume?.spawned ?? 0
  let spawnedBuild = resume?.spawnedBuild ?? 0
  /** Build agents running right now (the crew width, unlike the lifetime count above). */
  let runningBuild = 0
  // The cut-off team's unfinished agents never reported, so they give their places back.
  if (resume?.team) {
    const unfinished = resume.team.plan.agents.filter((_, i) => !resume.team!.done[`${resume.team!.team}~${i + 1}`]).length
    spawnedBuild = Math.max(0, spawnedBuild - unfinished)
  }
  // The planned team while it runs (carried by every checkpoint), and how many lanes the
  // team being admitted has: each takes a share of what the turn can still pay for.
  let teamState: TeamState | null = null
  let teamWidth = 1
  let lastTodos: string | null = resume?.lastTodos ?? null
  // Files a RUNNING build agent owns (path → lane) — two concurrent writers of one file
  // would silently overwrite each other, so the second spawn is refused.
  const ownership = new Map<string, string>()
  // Model, thinking, effort, system and tools — the cache prefix, shared with the
  // pre-warm (see widgetRequestBase). write_api_spec is offered ONLY when the caller
  // passed onApiSpec, so an executor that cannot persist a spec never invites the model
  // to write one. `searchesEmitted` de-dups web_search results so a belt-and-suspenders
  // end-of-turn scan can't double-report a mid-turn search.
  const base = widgetRequestBase({ ...opts, apiSpec: internals?.apiSpecOffered ?? Boolean(opts.onApiSpec) })
  const tools = base.tools ?? []
  const searchesEmitted = new Set<string>()
  // Whether an earlier round already streamed reasoning — each round's summary then
  // starts a new paragraph instead of running on from the last sentence.
  let thoughtBefore = resume?.thoughtBefore ?? false

  // ── Verifier bookkeeping ──────────────────────────────────────────────────
  // Every probe_url URL dispatched this turn — the model's own probes AND the
  // verifier's — so the verifier never re-probes what was already checked.
  const probed: string[] = resume ? [...resume.probed] : []
  // Every file this turn wrote — the builder's writes and its build agents' — so the split
  // pass only asks for the modules THIS turn left oversized (see ~/codegen/granularity).
  const touched = new Set<string>(resume?.touched ?? [])
  const noteTouched = (name: string, input: Record<string, unknown>): void => {
    if ((name === 'write_file' || name === 'edit_file') && typeof input.path === 'string') touched.add(input.path)
    else if (name === 'move_file' && typeof input.to === 'string') touched.add(input.to)
    else if (name === 'write_widget') touched.add('index.js')
  }
  // The latest write_widget module (for executors with no `snapshot`), and the identity
  // of the tree the in-flight verification covers — canonicalTree(files) for a tree, the
  // bare source for a lone module, so the two never collide.
  let writtenCode: string | null = null
  let verifiedKey: string | null = null
  let verifyRun: Promise<string[]> | null = null
  /**
   * What the verifier's OWN probes found this turn, keyed by URL — a broken-endpoint
   * message, or null when that URL checked out.
   *
   * The verifier marks its targets as probed the moment a run starts, and a later file
   * change supersedes the run in flight and discards its result. Those two together used
   * to lose real findings: verify a lib that calls a dead endpoint, then edit an unrelated
   * line of index.js, and the replacement run sees the URL as "already probed", returns
   * clean, and the widget ships with the 404 — the probe was paid for and its verdict
   * thrown away. Under the file tools that sequence (write a module, then wire it up) is
   * the NORMAL shape of a build, so the verdicts are kept for the whole turn and re-applied
   * to any later run whose code still calls the same endpoint.
   */
  const verifierVerdicts = new Map<string, string | null>()
  let verifierProbeNo = 0

  /** Lint + probe the written tree. Started (never awaited) the moment a round
   *  changes it, so it overlaps the model's next round; the repair phase below is
   *  the only consumer. A later change supersedes the run in flight — the stale run
   *  stays silent (no 'done' event) and its result is discarded. */
  const startVerification = (code: string, files?: WidgetFile[]): void => {
    const key = files ? canonicalTree(files) : code
    verifiedKey = key
    verifyRun = (async () => {
      const issues: string[] = []
      try {
        issues.push(...(opts.verify?.lint?.(code, files) ?? []))
        // Every file's calls, not the entry's: a lib/net.js that fetches an unprobed
        // endpoint is exactly as broken as index.js doing it.
        const scanned = files ? scannableCode({ files }) : code
        const targets = unprobedHttpUrls(scanned, probed).slice(0, MAX_VERIFY_PROBES)
        opts.onAgent?.({ id: 'verifier', state: 'working', count: targets.length })
        if (targets.length) {
          probed.push(...targets)
          const verdicts = await Promise.all(
            targets.map(async (url) => {
              const input = { url }
              const id = `verifier-${++verifierProbeNo}`
              const began = Date.now()
              opts.onToolStart?.({ id, name: 'probe_url', input, agent: 'verifier' })
              let out: string
              let ok = true
              try {
                out = normalizeToolResult(await opts.executeTool('probe_url', input, { agent: 'verifier' })).content
              } catch (e) {
                ok = false
                out = `Probe failed before reaching the API: ${e instanceof Error ? e.message : String(e)}`
              }
              opts.onToolEnd?.({ id, name: 'probe_url', input, ok, result: out, meta: toolMetaFromResult('probe_url', out), ms: Date.now() - began, agent: 'verifier' })
              const verdict = probeIssue(url, out)
              verifierVerdicts.set(url, verdict)
              return verdict
            })
          )
          issues.push(...verdicts.filter((v): v is string => !!v))
        }
        // Carry forward what an EARLIER run of this turn found, for every endpoint the
        // code still calls. Without this a superseded run's findings are lost outright.
        for (const [url, verdict] of verifierVerdicts) {
          if (verdict && scanned.includes(url) && !issues.includes(verdict)) issues.push(verdict)
        }
      } catch {
        // The verifier must never break a build — an internal failure verifies clean.
      }
      // A newer write superseded this run mid-flight: its verdict is stale.
      if (verifiedKey === key) opts.onAgent?.({ id: 'verifier', state: 'done', issues: issues.length })
      return issues
    })()
  }

  /** Check a tree with a backend for real. A row in the verifier's lane, so the user sees it
   *  run; never rejects. */
  const runPreflight = async (files: WidgetFile[]): Promise<string[]> => {
    const id = `verifier-${++verifierProbeNo}`
    const input = {}
    const began = Date.now()
    opts.onAgent?.({ id: 'verifier', state: 'working', count: 0 })
    opts.onToolStart?.({ id, name: 'check_backend', input, agent: 'verifier' })
    let issues: string[] = []
    try {
      issues = (await opts.verify?.preflight?.(files)) ?? []
    } catch {
      issues = []
    }
    const result = issues.length ? issues.join('\n') : 'The backend loads and every declared handler exists.'
    opts.onToolEnd?.({ id, name: 'check_backend', input, ok: !issues.length, result, ms: Date.now() - began, agent: 'verifier' })
    opts.onAgent?.({ id: 'verifier', state: 'done', issues: issues.length })
    return issues
  }

  type ToolResultBlock = { type: 'tool_result'; tool_use_id?: string; content: string; is_error?: boolean }

  /** Execute one tool call and shape its tool_result. Shared by the round runner's
   *  parallel dispatch below. Every path — refusal, invalid input, internal tool,
   *  executor — emits exactly one onToolStart and one onToolEnd, so the transcript is
   *  a complete account of what the model asked for. */
  const executeOne = async (tu: ContentBlock, raw: string | undefined): Promise<ToolResultBlock> => {
    const name = tu.name ?? ''
    const input = (tu.input ?? {}) as Record<string, unknown>
    const id = tu.id
    const began = Date.now()
    opts.onToolStart?.({ id, name, input })
    const end = (ok: boolean, result: string, meta?: WidgetToolMeta) => {
      opts.onToolEnd?.({ id, name, input, ok, result, meta: meta ?? toolMetaFromResult(name, result), ms: Date.now() - began })
    }
    const refuse = (content: string): ToolResultBlock => {
      end(false, content)
      return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content }
    }
    // Strict-parse an eager-streamed input first (the API did not validate it), then
    // the lane's policy — a plan-mode write or a subagent reaching past its whitelist.
    const bad = invalidToolInput(tools.find((t) => t.name === name) as ToolDef | undefined, tu.input, raw)
    if (bad) return refuse(bad)
    const refusal = policy?.(name, input) ?? null
    if (refusal) return refuse(refusal)
    if (name === 'probe_url' && typeof input.url === 'string') probed.push(input.url)
    if (name === 'write_widget' && typeof input.code === 'string' && input.code.trim()) writtenCode = input.code
    // Handled HERE, not in any executor's dispatcher: all four executors share
    // this loop, so arming it once arms it everywhere and none of them can
    // answer "Unknown tool: write_api_spec" (see ~/codegen/apiSpecTool).
    if (name === 'write_api_spec' && opts.onApiSpec) {
      const outcome = applyApiSpecTool(input)
      if (outcome.spec) opts.onApiSpec(outcome.spec)
      end(Boolean(outcome.spec), outcome.message)
      return { type: 'tool_result' as const, tool_use_id: tu.id, content: outcome.message }
    }
    if (name === 'set_todos') {
      const items = normalizeTodos(input)
      if (!items) return refuse('set_todos needs items: [{ text, status: "pending" | "in_progress" | "done" }], 1 to 10 of them.')
      const key = JSON.stringify(items)
      if (key === lastTodos) {
        const msg = 'Todo list unchanged — call set_todos only when a status changes.'
        end(true, msg)
        return { type: 'tool_result' as const, tool_use_id: tu.id, content: msg }
      }
      lastTodos = key
      opts.onTodo?.(items)
      const msg = `Todos: ${items.filter((it) => it.status === 'done').length}/${items.length} done.`
      end(true, msg)
      return { type: 'tool_result' as const, tool_use_id: tu.id, content: msg }
    }
    if (name === 'plot_data') {
      const spec = parsePlotSpec(input)
      if (!spec) return refuse('plot_data needs type (line|bar|area|scatter) and series: [{ name, values: number[] }] with at least one finite number.')
      opts.onPlot?.(spec)
      const msg = `Plotted ${spec.series.length} series (${spec.series[0]!.values.length} points) as a ${spec.type} chart in the chat.`
      end(true, msg)
      return { type: 'tool_result' as const, tool_use_id: tu.id, content: msg }
    }
    if (name === 'run_agent') return runSubagent(tu, input, end)
    if (name === 'run_agents') return runTeam(tu, input, end)
    let out: ToolExecution
    try {
      // The tool_use id rides along so a browser-executed tool (run_js) can be keyed by it.
      out = normalizeToolResult(await opts.executeTool(name, input, { toolUseId: id }))
      if (out.ok !== false) noteTouched(name, input)
    } catch (e) {
      out = { content: `Error reading doc: ${e instanceof Error ? e.message : String(e)}`, ok: false }
    }
    end(out.ok !== false, out.content, out.meta)
    return { type: 'tool_result' as const, tool_use_id: tu.id, content: out.content }
  }

  // Identical (role, task) calls in one round share a single child — the model
  // occasionally asks twice; both get the same report.
  let roundAgents = new Map<string, Promise<ToolResultBlock>>()

  /**
   * run_agents: start every entry as its own subagent lane AT ONCE (lane ids
   * `<tool_use id>~<n>`), then hand the builder one result with every report. Each entry
   * goes through runSubagent, so the caps, the ownership rules and plan mode apply per
   * agent exactly as for run_agent — a refused entry is reported, its siblings still run.
   */
  const runTeam = (
    tu: ContentBlock,
    input: Record<string, unknown>,
    end: (ok: boolean, result: string, meta?: WidgetToolMeta) => void
  ): Promise<ToolResultBlock> => {
    const entries = Array.isArray(input.agents) ? input.agents.slice(0, Math.max(1, agentWidth)) : []
    if (!entries.length) {
      const content = 'run_agents needs agents: [{ role, task, files? }, …] — one entry per agent.'
      end(false, content)
      return Promise.resolve({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content })
    }
    const base = tu.id ?? `team-${roundNo}`
    // Started in order and synchronously up to their first await, so ownership and the caps
    // see the earlier siblings before a later one is admitted. Staggered like a planned
    // team: agent 1 writes the shared prefix to the cache, the rest read it.
    const outerWidth = teamWidth
    teamWidth = entries.length
    const stagger = createStaggerGate(TEAM_STAGGER_MAX_MS)
    const runs = entries.map((entry, i) => {
      const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
      return runSubagent({ ...tu, id: `${base}~${i + 1}` }, e, () => {}, {
        team: base,
        visible: true,
        ...(i === 0 ? { onFirstByte: stagger.release } : { gate: stagger.ready })
      })
    })
    // A first agent refused before it ever streamed must not hold the others back.
    void runs[0]?.finally(stagger.release)
    void Promise.all(runs).finally(stagger.dispose)
    teamWidth = outerWidth
    return Promise.all(runs).then((results) => {
      const label = (e: unknown) => {
        const o = (e && typeof e === 'object' ? e : {}) as { role?: unknown; files?: unknown }
        const files = Array.isArray(o.files) ? o.files.filter((f) => typeof f === 'string').join(', ') : ''
        return `${typeof o.role === 'string' ? o.role : 'agent'}${files ? ` — ${files}` : ''}`
      }
      const content = results
        .map((r, i) => `## Agent ${i + 1} (${label(entries[i])})${r.is_error ? ' — not run' : ''}\n${r.content}`)
        .join('\n\n')
      const ok = results.some((r) => !r.is_error)
      end(ok, content)
      return { type: 'tool_result' as const, tool_use_id: tu.id, content, ...(ok ? {} : { is_error: true }) }
    })
  }

  /**
   * Delegate to a subagent: a NESTED loop over the same client with the same request
   * prefix — `base` (model, thinking, effort, system, tools, speed) and `history[0]` (the
   * cached stable context block) — so its first round reads the parent's cache entry
   * instead of writing a new one. Only the last message differs: the role brief. The
   * lane's tool whitelist is enforced by `policy` (the brief states it too); its deltas,
   * boundaries, thinking and code patches never reach the parent's callbacks — only tool
   * events (tagged with this call's id), usage (billed to the turn) and the final report.
   */
  const runSubagent = (
    tu: ContentBlock,
    input: Record<string, unknown>,
    end: (ok: boolean, result: string, meta?: WidgetToolMeta) => void,
    launch?: LaneLaunch
  ): Promise<ToolResultBlock> => {
    const refuse = (content: string): ToolResultBlock => {
      end(false, content)
      // A planned lane is already on the board, waiting, and a run_agents entry belongs on
      // its team's board: either has to show that it will not run.
      if (launch?.visible || launch?.gate !== undefined || launch?.onFirstByte) {
        const refusedRole: SubagentRole = input.role === 'review' ? 'review' : input.role === 'research' ? 'research' : 'build'
        const title = launch.title ?? (typeof input.task === 'string' ? input.task.trim().slice(0, SUBAGENT_TITLE_MAX_CHARS) : undefined)
        opts.onAgent?.({ id: tu.id ?? 'agent', role: refusedRole, state: 'failed', title, team: launch.team, summary: content })
      }
      return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content }
    }
    const role: SubagentRole = input.role === 'review' ? 'review' : input.role === 'build' ? 'build' : 'research'
    const isBuild = role === 'build'
    const task = typeof input.task === 'string' ? input.task.trim() : ''
    const files = isBuild ? normalizeOwnedFiles(input.files) : []
    if (!isChat || depth > 0) return Promise.resolve(refuse('Agents cannot delegate. Finish your own task and report.'))
    if (teamMode === 'solo') return Promise.resolve(refuse(SOLO_DELEGATION_REFUSAL))
    if (!opts.agents) return Promise.resolve(refuse('Delegation is off for this run — research with probe_url / search_public_apis / get_venue_doc yourself.'))
    if (!task) return Promise.resolve(refuse('run_agent needs a task: everything the agent must know, self-contained.'))
    if (opts.maxTokens < SUBAGENT_MIN_PARENT_MAX_TOKENS) return Promise.resolve(refuse('Delegation is off for this turn (output budget too small). Continue yourself.'))
    if (isBuild && opts.plan) return Promise.resolve(refuse('Plan mode: build agents write files, and this turn changes nothing. Put the split into set_todos instead.'))
    if (isBuild && !files.length) return Promise.resolve(refuse("A build agent needs files: the paths it owns and writes (e.g. ['lib/chart.js']). Give each agent different files."))
    const key = `${role}\n${task}\n${files.join(',')}`
    const shared = roundAgents.get(key)
    if (shared) {
      return shared.then((r) => {
        end(!r.is_error, r.content)
        return { ...r, tool_use_id: tu.id }
      })
    }
    if (isBuild) {
      if (runningBuild >= agentWidth) {
        return Promise.resolve(refuse(`${agentWidth} build agents are already running — the most at once. Wait for their reports, then delegate the rest or write it yourself.`))
      }
      if (spawnedBuild >= agentLifetime) {
        return Promise.resolve(refuse(`The build-agent budget for this turn is used up (${agentLifetime} agents). Write the remaining files yourself.`))
      }
      const clash = files.find((f) => [...ownership.keys()].some((o) => ownedPath([o], f) || ownedPath([f], o)))
      if (clash) {
        return Promise.resolve(refuse(`${clash} is already owned by another build agent running now. Give this agent different files, or wait for that one's report.`))
      }
    } else if (spawned >= researchCap) {
      return Promise.resolve(refuse(`Delegation budget for this turn is used up (${researchCap} agents). Continue the work yourself with probe_url / search_public_apis / get_venue_doc.`))
    }
    const left = timeLeft()
    if (left < MIN_SUBAGENT_TIME_MS) {
      return Promise.resolve(refuse(`Not enough time is left in this step to run an agent (${Math.max(0, Math.round(left / 1000))}s). End this round briefly (the build continues in a fresh step with a full clock), or continue yourself.`))
    }
    if (isBuild) {
      spawnedBuild++
      runningBuild++
    } else spawned++
    const laneId = tu.id ?? `agent-${spawned + spawnedBuild}`
    for (const f of files) ownership.set(f, laneId)
    // Read now, while the team is being admitted: the await below comes after it is reset.
    const width = Math.max(1, teamWidth)
    // Several run_agent calls of one round are one team too (the round's id gathers them).
    const team = launch?.team ?? `round-${roundNo}`
    const run = (async (): Promise<ToolResultBlock> => {
      if (launch?.gate) await launch.gate
      const began = Date.now()
      opts.timer?.agent(laneId, 'start')
      // A real AbortController: the child's stream must STOP when its box ends — an
      // abandoned promise would keep streaming and billing after the parent moved on.
      const ac = new AbortController()
      const onParentAbort = () => ac.abort()
      opts.signal?.addEventListener('abort', onParentAbort)
      // The owner's Stop for this one lane.
      const stopSignal = opts.agents?.stopSignal?.(laneId)
      stopSignal?.addEventListener('abort', onParentAbort)
      if (stopSignal?.aborted) ac.abort()
      const box = Math.min(SUBAGENT_TIMEOUT_MS[role], Math.max(1000, timeLeft() - SUBAGENT_DEADLINE_MARGIN_MS))
      const timer = setTimeout(() => ac.abort(), box)
      let childUsage = zeroUsage()
      // Rounds the child ran: one per boundary after its first round (a response without a
      // usage object still counts — every round is one model call).
      let childRounds = 0
      let childBoundaries = 0
      let report = ''
      let failed = false
      let userStopped = false
      // What a build agent actually wrote — the parent needs it to integrate, whatever the
      // report says (and even when the agent ran out of time mid-report).
      const wrote = new Map<string, number | undefined>()
      const floor = codegenMinOutputTokens(opts.model, Boolean(opts.thinking))
      const roleCap = isBuild ? BUILD_AGENT_MAX_TOKENS : SUBAGENT_MAX_TOKENS
      // Each lane gets its SHARE of what the turn can pay for. Clamping every lane against the
      // whole amount let a team of eight spend past the hold, and settlement clamps to the
      // hold: the overrun was simply not paid for.
      const affordable = opts.agents?.outputLeft?.() ?? Number.POSITIVE_INFINITY
      const childMax = Math.max(floor, Math.min(opts.maxTokens, Math.max(roleCap, floor), Math.floor(affordable / width)))
      const log = (e: Omit<AgentLogActivity, 'id'>) => opts.onAgentLog?.({ id: laneId, ...e })
      opts.onAgent?.({
        id: laneId,
        role,
        title: launch?.title ?? task.slice(0, SUBAGENT_TITLE_MAX_CHARS),
        state: 'working',
        team,
        at: began,
        ...(files.length ? { files } : {})
      })
      // The line this lane is writing, for the board: a bounded tail and a line count, never
      // the file (forwarding whole files per chunk is what once made builds quadratic).
      let codePath = ''
      let codeTail = ''
      let codeLines = 0
      let lastTick = 0
      const tickCode = (patch: WidgetCodePatch) => {
        const chunk = 'replace' in patch ? patch.replace : patch.append
        if ('replace' in patch) {
          if (patch.path) {
            codePath = patch.path
            log({ kind: 'write', path: patch.path })
          }
          codeTail = ''
          codeLines = 0
        }
        codeLines += chunk.split('\n').length - 1
        codeTail = (codeTail + chunk).slice(-CODE_LINE_MAX_CHARS * 2)
        const now = Date.now()
        if (now - lastTick < CODE_TICK_MS) return
        lastTick = now
        log({ kind: 'code', path: codePath, line: lastCodeLine(codeTail), lines: codeLines })
      }
      let sawByte = false
      let firstByteMs: number | undefined
      const firstByte = () => {
        if (sawByte) return
        sawByte = true
        firstByteMs = Date.now() - began
        opts.timer?.agent(laneId, 'firstByte')
        launch?.onFirstByte?.()
      }
      try {
        report = await runWidgetToolLoop(
          {
            ...opts,
            history: [opts.history![0]!, { role: 'user', content: buildAgentBrief({ role, task, files, webSearch: Boolean(opts.serverTools?.length), contract: launch?.contract }) }],
            maxRounds: SUBAGENT_MAX_ROUNDS[role],
            maxTokens: childMax,
            executeTool: (n, i, c) => opts.executeTool(n, i, { ...c, agent: laneId }),
            plan: undefined,
            agents: undefined,
            slice: undefined,
            verify: undefined,
            onApiSpec: undefined,
            planner: undefined,
            onAck: undefined,
            onPlan: undefined,
            onActivity: () => { firstByte(); opts.onActivity?.() },
            onTodo: undefined,
            onPlot: undefined,
            onAgent: undefined,
            onAgentLog: undefined,
            // The child's live log: its prose, reasoning and round boundaries go to ITS card,
            // and a file it opens shows as a running write row there.
            onDelta: (d) => log({ kind: 'text', d }),
            onThinking: (d) => log({ kind: 'thinking', d }),
            onTurnBoundary: () => { childBoundaries++; log({ kind: 'boundary' }) },
            onWidgetCodeDelta: isBuild ? tickCode : undefined,
            onPhase: (phase) => log({ kind: 'phase', phase }),
            onToolStart: (e) => opts.onToolStart?.({ ...e, agent: laneId }),
            onToolEnd: (e) => {
              if (isBuild && e.ok && (e.name === 'write_file' || e.name === 'edit_file') && typeof e.input.path === 'string') {
                wrote.set(e.input.path, e.meta?.lines)
                touched.add(e.input.path)
              }
              opts.onToolEnd?.({ ...e, agent: laneId })
            },
            onSearchStart: (e) => opts.onSearchStart?.({ ...e, agent: laneId }),
            onSearchResult: (e) => opts.onSearchResult?.({ ...e, agent: laneId }),
            onUsage: (u, info) => {
              childUsage = addUsage(childUsage, u)
              childRounds++
              opts.onUsage?.(u, { round: info.round, agent: laneId })
            },
            signal: ac.signal
          },
          isBuild
            ? { depth: depth + 1, budget: buildBudget, policy: rolePolicy(role, files), reserve: 0, apiSpecOffered: Boolean(opts.onApiSpec) }
            : { depth: depth + 1, budget, policy: rolePolicy(role), apiSpecOffered: Boolean(opts.onApiSpec) }
        )
      } catch {
        // Timed out, aborted, or the API failed: the model gets what the child managed.
        failed = true
      } finally {
        // The owner's Stop — however the child's loop ended on it (a throw, or an early
        // return when it was stopped before its first round).
        if (stopSignal?.aborted && !opts.signal?.aborted) {
          userStopped = true
          failed = true
        }
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onParentAbort)
        stopSignal?.removeEventListener('abort', onParentAbort)
        if (isBuild) runningBuild = Math.max(0, runningBuild - 1)
        for (const f of files) if (ownership.get(f) === laneId) ownership.delete(f)
        // A first lane that died before its first byte must not hold the others back.
        launch?.onFirstByte?.()
        opts.timer?.agent(laneId, 'end')
      }
      let text = report.trim()
      if (role === 'review' && text) text = stripFencedCode(text)
      if (text.length > SUBAGENT_RESULT_MAX_CHARS) {
        text = `${text.slice(0, SUBAGENT_RESULT_MAX_CHARS)}\n…(trimmed to ${SUBAGENT_RESULT_MAX_CHARS} chars — ask for a narrower task if you need more)`
      }
      const summary = text
      if (isBuild) {
        const list = [...wrote].map(([p, lines]) => (typeof lines === 'number' ? `${p} (${lines} lines)` : p))
        const written = list.length ? `Files written: ${list.join(', ')}.` : 'It wrote no files.'
        const missing = files.filter((f) => !f.endsWith('/') && !wrote.has(f))
        const gaps = missing.length ? ` Not written: ${missing.join(', ')} — write them yourself or re-delegate.` : ''
        const stopped = userStopped
          ? 'The user stopped this agent before it finished — do not re-delegate its files unless they ask. '
          : failed ? 'The agent stopped before finishing (its time box or the API ended it). ' : ''
        text = `${stopped}${written}${gaps}${text ? `\n\n${text}` : ''}`
      } else if (userStopped) {
        text = `The user stopped this agent before it finished.${text ? `\n\n${text}` : ''}`
      }
      opts.onAgent?.({
        id: laneId,
        role,
        state: userStopped ? 'stopped' : failed && !summary && !wrote.size ? 'failed' : 'done',
        ms: Date.now() - began,
        tokens: childUsage.outputTokens,
        usage: childUsage,
        model: opts.speed === 'fast' ? `${opts.model}-fast` : opts.model,
        ...(firstByteMs !== undefined ? { firstByteMs } : {}),
        team,
        rounds: Math.max(childRounds, childBoundaries + 1),
        ...(summary ? { summary: summary.slice(0, SUBAGENT_SUMMARY_MAX_CHARS) } : {})
      })
      if (!text) {
        end(false, 'The agent produced no report.')
        return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content: 'The agent produced no report.' }
      }
      end(true, text)
      return { type: 'tool_result', tool_use_id: tu.id, content: text }
    })()
    roundAgents.set(key, run)
    return run
  }

  /** One model round: stream a turn, surface its activity, and — on a tool turn —
   *  execute every call CONCURRENTLY and append the results. `repair` rounds keep the
   *  settled reply, and write their prose to the verifier's log. */
  const runRound = async (repair = false): Promise<'tools' | 'pause' | 'final'> => {
    const round = ++roundNo
    roundAgents = new Map()
    // The reply the user reads says what was built. A repair round's prose says what it just
    // fixed ("I removed the fallback"), which is no summary of the build, and asking the model
    // not to write it was tried: it writes it anyway. So once a reply has settled, a repair
    // never replaces it.
    const keepReply = repair && Boolean(lastTurnText)
    const stream = widgetMessagesApi(opts.client, base).stream(
      {
        ...base,
        max_tokens: opts.maxTokens,
        // Cache the growing conversation too — see withCacheBreakpoint.
        messages: withCacheBreakpoint(messages)
      },
      opts.signal ? { signal: opts.signal } : undefined
    )

    let turnText = ''
    let sawText = false
    let sawThinking = false
    let sawWidgetCode = false
    if (depth === 0 && opts.timer) {
      const timer = opts.timer
      stream.on('streamEvent', () => timer.mark('firstByte'))
      stream.on('text', () => timer.mark('firstText'))
    }
    stream.on('thinking', (delta) => {
      if (!sawThinking) {
        sawThinking = true
        opts.onPhase?.('thinking')
        if (thoughtBefore) opts.onThinking?.('\n\n')
        thoughtBefore = true
      }
      opts.onThinking?.(delta)
    })
    stream.on('text', (delta) => {
      if (!sawText) {
        sawText = true
        opts.onPhase?.('writing')
        // Only when there is no settled reply to keep (see `keepReply`).
        if (repair && !keepReply) opts.onTurnBoundary?.()
      }
      turnText += delta
      // What a repair says about itself is the verifier's log, not the reply.
      if (keepReply) opts.onAgentLog?.({ id: 'verifier', kind: 'text', d: delta })
      else opts.onDelta(delta)
    })
    // How much of the module the consumer has already been sent, and what has not
    // been flushed yet. Both are per-ROUND: a repair round rewrites the module from
    // scratch, so its first record must reset the consumer's buffer rather than
    // append to the previous round's source.
    let emittedCode = ''
    let pendingCode = ''
    let lastFlush = 0
    const flushCode = () => {
      if (!pendingCode) return
      opts.onWidgetCodeDelta?.({ append: pendingCode })
      pendingCode = ''
      lastFlush = Date.now()
    }
    /** Put the file being written on the stage — a patch, never the whole snapshot. */
    const showCode = (code: string, path: string | null) => {
      if (code === emittedCode) return
      if (!sawWidgetCode) {
        sawWidgetCode = true
        opts.onPhase?.('writing')
      }
      if (emittedCode && code.startsWith(emittedCode)) {
        pendingCode += code.slice(emittedCode.length)
        emittedCode = code
        if (pendingCode.length >= WIDGET_CODE_CHUNK_CHARS || Date.now() - lastFlush >= WIDGET_CODE_FLUSH_MS) flushCode()
        return
      }
      pendingCode = ''
      emittedCode = code
      lastFlush = Date.now()
      opts.onWidgetCodeDelta?.(path ? { replace: code, path } : { replace: code })
    }
    // Each content block's raw input JSON, by block index (also for invalidToolInput),
    // and readers for the file the open block is writing.
    //
    // Decoded from the RAW deltas, not the SDK's `inputJson` snapshot: its partial-JSON
    // parser drops an unterminated string entirely, so `snapshot.content` only appeared
    // once the model had closed the string — the whole file at once, after every line of
    // it had already been generated. Only write_file / write_widget stream to the stage;
    // edit_file's snippet would replace the stage's whole module with a fragment.
    const rawInput: string[] = []
    let live: { index: number; source: (raw: string) => string | null; path: (raw: string) => string | null } | null = null
    stream.on('streamEvent', (ev) => {
      opts.onActivity?.()
      if (typeof ev.index !== 'number') return
      if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
        const key = ev.content_block.name === 'write_file' ? 'content' : ev.content_block.name === 'write_widget' ? 'code' : null
        live = key ? { index: ev.index, source: jsonStringReader(key), path: jsonStringReader('path') } : null
        // A new file opens with a replace, after the previous one's tail is out.
        flushCode()
        emittedCode = ''
        return
      }
      if (ev.type !== 'content_block_delta' || ev.delta?.type !== 'input_json_delta') return
      const raw = (rawInput[ev.index] ?? '') + (ev.delta.partial_json ?? '')
      rawInput[ev.index] = raw
      if (live?.index !== ev.index) return
      const code = live.source(raw)
      if (code) showCode(code, live.path(raw))
    })
    const msg = await stream.finalMessage()
    // The tail is below the coalescing threshold by definition — flush it before the
    // round settles, so the stage shows the closing lines rather than stopping short.
    flushCode()
    const turnUsage = usageFromMessage(msg)
    if (turnUsage) opts.onUsage?.(turnUsage, { round })
    if (!keepReply && (turnText || !repair)) lastTurnText = turnText

    const content = Array.isArray(msg.content) ? msg.content : []
    // Surface any web searches this turn ran (server tool — resolves in-turn).
    emitSearches(content, searchesEmitted, opts)

    const toolUses = content.filter((b) => b.type === 'tool_use')

    // ── Output-cap guard ────────────────────────────────────────────────────
    // A turn that ran out of output budget mid-answer must never be allowed to
    // produce code. The SDK accumulates tool input with a TOLERANT partial-JSON
    // parser, so `write_widget` still arrives as a well-formed { code: string } —
    // with the module cut off mid-statement. Executing it commits a version that
    // never worked, and `affordableMaxTokens` clamps max_tokens to the balance, so
    // a low-balance account truncates at the same character on every retry.
    //
    // One-shot mode carries the same hazard through a different channel: there the
    // MODULE IS THE PROSE, so truncated text is a truncated module. Chat mode with
    // prose and no tool call is the one safe case — the answer is merely short, and
    // nothing is persisted from it — so it is deliberately allowed through.
    if (msg.stop_reason === 'max_tokens' && (toolUses.length > 0 || !isChat)) {
      throw new CodegenOutputTruncatedError(Boolean(turnText) || toolUses.length > 0)
    }
    // A refusal can cut a tool_use off mid-input (eager streaming hands it over
    // unvalidated) — never run that turn's tools. Reaching here means every model in the
    // chain declined (the server-side fallback retries only some categories). Ending on
    // nothing reads as a hang or a bug, so the reply says what happened.
    if (msg.stop_reason === 'refusal') {
      if (!turnText.trim() && !keepReply) {
        opts.onDelta(REFUSAL_REPLY)
        lastTurnText = REFUSAL_REPLY
      }
      return 'final'
    }

    if (!toolUses.length) {
      // The server-tool loop hit its per-turn cap mid-turn: resend the assistant
      // content to resume (no user turn — the API detects the trailing server tool).
      if (msg.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content })
        return 'pause'
      }
      return 'final' // final turn — pure code / answer
    }

    // Tool turn: echo the assistant content (thinking + server results + tool_use)
    // back, then the tool results, and continue. The calls are independent reads
    // (doc fetches, endpoint probes), so they run CONCURRENTLY — a round asking for
    // three probes costs one probe's latency, not three. Result order mirrors the
    // tool_use block order either way.
    opts.onPhase?.('reading-docs')
    messages.push({ role: 'assistant', content })
    teamWidth = Math.max(1, toolUses.filter((tu) => tu.name === 'run_agent').length)
    const dispatched = toolUses.map((tu) => executeOne(tu, rawInput[content.indexOf(tu)]))
    teamWidth = 1
    const results = await Promise.all(dispatched)
    messages.push({ role: 'user', content: results })
    // A changed tree arms (or re-arms) the verifier, which then runs concurrently
    // with the model's next round — usually its prose summary. The executor's
    // snapshot sees every file tool; the write_widget input is the fallback for an
    // executor that has no draft to snapshot.
    armVerifier()
    return 'tools'
  }

  /** The tree changed: start checking it while the model's next round runs. */
  function armVerifier(): void {
    if (!opts.verify) return
    const snap = opts.verify.snapshot?.()
    if (snap && snap.code.trim()) {
      if (canonicalTree(snap.files) !== verifiedKey) startVerification(snap.code, snap.files)
    } else if (writtenCode && writtenCode !== verifiedKey) {
      startVerification(writtenCode)
    }
  }

  /** The resumable state at a round boundary (see LoopCheckpoint). */
  const checkpoint = (rounds: number): LoopCheckpoint => ({
    v: 1,
    tail: messages.slice(historyLen),
    rounds,
    roundNo,
    budget: budget.remaining,
    buildBudget: buildBudget.remaining,
    spawned,
    spawnedBuild,
    lastTodos,
    lastTurnText,
    probed: [...probed],
    thoughtBefore,
    ...(teamState ? { team: teamState } : {}),
    ...(touched.size ? { touched: [...touched] } : {})
  })

  /**
   * Run a plan's team, with no builder round first. Lane ids are `<team>~<n>`, like any team.
   * Everything is checkpointed as it lands: a worker that dies mid-team must not lose the
   * files of the agents that had finished, and only a checkpoint carries them to a resume.
   */
  const runPlannedTeam = async (plan: TurnPlan): Promise<void> => {
    const team = 'plan'
    const laneId = (i: number) => `${team}~${i + 1}`
    opts.onPlan?.({
      team,
      title: plan.title,
      agents: plan.agents.map((a, i) => ({ id: laneId(i), title: a.title, files: a.files }))
    })
    opts.timer?.mark('plan')
    const state: TeamState = { team, plan, done: {} }
    teamState = state
    opts.slice?.onCheckpoint?.(checkpoint(0))

    // The first agent writes the shared prefix to the cache; the rest read it.
    let release = () => {}
    const firstStarted = new Promise<void>((resolve) => { release = resolve })
    const stagger = setTimeout(release, TEAM_STAGGER_MAX_MS)
    teamWidth = plan.agents.length
    const runs = plan.agents.map((agent, i) =>
      runSubagent(
        { type: 'tool_use', id: laneId(i), name: 'run_agents' },
        { role: 'build', task: agent.brief, files: agent.files },
        () => {},
        { team, title: agent.title, contract: plan.contract, ...(i === 0 ? { onFirstByte: release } : { gate: firstStarted }) }
      ).then((result) => {
        state.done[laneId(i)] = result.is_error ? `This agent did not run: ${result.content}` : result.content
        opts.slice?.onCheckpoint?.(checkpoint(0))
      })
    )
    teamWidth = 1
    await Promise.all(runs)
    clearTimeout(stagger)
    opts.timer?.mark('agentsDone')

    messages.push({ role: 'user', content: teamHandoff(state) })
    teamState = null
    armVerifier()
    opts.slice?.onCheckpoint?.(checkpoint(0))
  }

  // A resumed slice re-verifies the tree it inherits: the run that was checking it died
  // with the previous worker, and a tree nobody verified must not ship unverified.
  if (resume && opts.verify) {
    const snap = opts.verify.snapshot?.()
    if (snap && snap.code.trim()) startVerification(snap.code, snap.files)
  }

  // ── The front door ────────────────────────────────────────────────────────
  // On existing code it runs alongside the builder, so it adds no wait. On a new widget the
  // builder waits for it, because a plan decides what happens next.
  let frontDoor: Promise<TurnPlan | null> | null = null
  if (depth === 0 && isChat && !resume && !opts.plan && opts.planner && opts.maxTokens >= SUBAGENT_MIN_PARENT_MAX_TOKENS && !hasAttachments(opts.history)) {
    const planner = opts.planner
    const timer = opts.timer
    frontDoor = runTurnPlanner({
      client: opts.client as never,
      userText: planner.userText,
      files: planner.files,
      // A plan needs agents to run it: without delegation (or with Turbo off) the turn only
      // wants the sentence.
      greenfield: planner.greenfield && Boolean(opts.agents) && agentWidth >= 2,
      billingModel: planner.billingModel,
      maxAgents: agentWidth,
      signal: opts.signal,
      onAck: (delta) => { timer?.mark('ack'); opts.onAck?.(delta) },
      onUsage: (u) => opts.onUsage?.(u, { round: 0, agent: 'planner' })
    })
    if (planner.greenfield && opts.agents && agentWidth >= 2) {
      const plan = await frontDoor
      const perAgent = plan ? (opts.agents.outputLeft?.() ?? Number.POSITIVE_INFINITY) / plan.agents.length : 0
      if (plan && perAgent >= MIN_TEAM_OUTPUT_PER_AGENT) {
        await runPlannedTeam(plan)
        if (opts.signal?.aborted) throw new Error('Generation aborted')
        // The team may have spent this slice's share: hand over at this clean boundary.
        if (opts.slice?.shouldYield?.()) throw new LoopYield(checkpoint(0))
      }
    }
  }

  const firstRound = resume?.rounds ?? 0
  for (let round = firstRound; round < maxRounds; round++) {
    // Stop before opening another turn if the consumer went away or we timed out.
    if (opts.signal?.aborted) throw new Error('Generation aborted')
    // This slice has done its share (its clock or its credit hold): hand the turn to the
    // next one at this clean boundary. Never before the slice's first round, so every
    // slice makes progress.
    if (depth === 0 && round > firstRound && opts.slice?.shouldYield?.()) throw new LoopYield(checkpoint(round))
    // The shared budget: a child leaves PARENT_RESERVE rounds for the builder and stops
    // (reporting what it has) when they are all that is left.
    if (!budget.take(reserve)) break
    // Rounds running out (a very long chat turn): say so while there is room to finish.
    if (depth === 0 && isChat && round > 0 && maxRounds - round === ROUNDS_LEFT_NOTICE && messages.at(-1)?.role === 'user') {
      messages = appendResumeNote(messages, `[Build note: ${ROUNDS_LEFT_NOTICE} model rounds remain in this turn. Finish every remaining part the user asked for now — delegate what is left to parallel build agents if it is large — wire it up, then reply.]`)
    }
    if (round > 0) opts.onTurnBoundary?.()
    const r = await runRound()
    if (depth === 0 && r !== 'final') opts.slice?.onCheckpoint?.(checkpoint(round + 1))
    if (r === 'final') break
  }

  // ── SMALL FILES, ALWAYS: the split pass ────────────────────────────────────
  // A module this turn left past MODULE_MAX_LINES is split now, while the turn's context is
  // hot, so the next build never has to read (or rewrite) one big file to change one thing.
  // Before the verifier settles, so the split tree is what gets verified. The reply already
  // on screen stays (runRound(true)); only this turn's files are asked about, so a small fix
  // does not trigger a refactor of modules it never touched.
  if (depth === 0 && isChat && !opts.plan && touched.size && opts.verify?.snapshot && !opts.signal?.aborted) {
    const snap = opts.verify.snapshot()
    const big = snap ? oversizedModules(snap.files, touched) : []
    if (big.length && budget.take()) {
      opts.onPhase?.('writing')
      messages.push({ role: 'user', content: splitModulesPrompt(big) })
      let r = await runRound(true)
      for (let calls = 1; r !== 'final' && calls < MAX_SPLIT_CALLS && !opts.signal?.aborted && budget.take(); calls++) {
        r = await runRound(true)
      }
    }
  }

  // ── Verifier settlement + automatic in-turn repair ────────────────────────
  // Await the verdict (usually already settled — it overlapped the prose round).
  // Real problems buy up to maxRepairRounds extra rounds NOW, while the build's
  // full context is hot, instead of shipping broken and waiting for the runtime
  // auto-repair to spend a whole new turn on it.
  if (opts.verify) {
    const maxRepairs = opts.verify.maxRepairRounds ?? 1
    // `verifyRun` is armed inside nested async helpers; without an explicit local
    // type, control-flow analysis narrows the binding to `null` here and makes the
    // awaited issues `never`.
    for (let repair = 0; ; repair++) {
      // Cast: CFA has often narrowed `verifyRun` to `null` by this point even though
      // `startVerification` arms it from inside `runRound`.
      const pending = verifyRun as Promise<string[]> | null
      if (!pending) break
      let issues = await pending
      verifyRun = null
      if (!issues.length && opts.verify.preflight && !opts.signal?.aborted) {
        const snap = opts.verify.snapshot?.()
        if (snap?.files.some((f) => f.path === MANIFEST_PATH)) issues = await runPreflight(snap.files)
      }
      if (!issues.length || repair >= maxRepairs || opts.signal?.aborted) break
      if (!budget.take()) break
      opts.onPhase?.('repairing')
      messages.push({ role: 'user', content: buildVerifierRepairPrompt(issues) })
      // A write re-arms verifyRun, which the next iteration settles; a text-only answer
      // leaves it null and ends the loop. A repair that reads first needs another call to
      // act on what it read: stopping here would leave those results unseen.
      let r = await runRound(true)
      for (let calls = 1; r !== 'final' && calls < MAX_REPAIR_CALLS && !opts.signal?.aborted && budget.take(); calls++) {
        r = await runRound(true)
      }
    }
  }

  // Alongside the builder its usage may still be on the way, and it is part of this turn.
  // Self-bounded, so this can never hold a finished turn for long.
  if (frontDoor) await frontDoor

  // Rounds exhausted (or the loop broke on the final turn): return the last text —
  // never nothing, so the caller can still lint/repair what was produced.
  return lastTurnText
}
