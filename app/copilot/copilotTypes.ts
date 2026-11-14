// The Copilot conversation data model — pure types shared by the composable, the
// IndexedDB layer, and the timeline UI (kept in its own leaf module so none of them
// import each other just for a type). Re-exported from useCopilot for back-compat.

import type { TokenUsage } from '~/codegen/usage'
import type { CopilotReasoningLevel } from '~/copilot/copilotContract'
import type { CrewLane, CrewMeta } from '~/crew/crewTypes'
import type { LoopEvent } from '~/copilot/copilotAgentLoop'

export type CopilotStatus = 'ready' | 'submitted' | 'streaming' | 'error'

export interface CopilotAttachment {
  id: string
  kind: 'image' | 'data'
  /** Display name / filename (e.g. "btc-chart.png"). */
  name: string
  mediaType: string
  /** Data URL — the <img> src for images, or the downloadable blob for data. */
  url: string
  /** Raw text for data attachments (JSON/CSV), used for the inline preview. */
  text?: string
  /** Approximate byte size, for the "· 1.2 KB" hint. */
  size?: number
  /** Where it came from, e.g. the widget title. */
  source?: string
}

/** A part of a USER turn: typed text or a staged attachment. */
export type CopilotPart =
  | { type: 'text', text: string }
  | { type: 'attachment', attachment: CopilotAttachment }

/** One web-search hit surfaced in the timeline. */
export interface CopilotSearchResult {
  title: string
  url: string
}

export type CopilotStepStatus = 'running' | 'done' | 'error'

/**
 * A widget build a tool step is driving. Set the moment the widget SHELL exists —
 * long before the step resolves — so the timeline can show the module being
 * written line by line instead of the tool's input JSON.
 *
 * Deliberately just a pointer: the code itself is never copied onto the
 * conversation (it would double every build in IndexedDB and in the cloud
 * replication of the thread). The card reads the live stream from the widget's own
 * generation state, and after a reload falls back to that widget's saved version.
 */
export interface CopilotBuildRef {
  widgetId: string
  /** 'create' — a brand-new widget; 'refine' — a rewrite of an existing one. */
  mode: 'create' | 'refine'
  title?: string
}

/**
 * A question a tool came back with instead of a result, plus the answers it
 * offers. The widget creator legitimately replies with a clarifying question
 * rather than building ("candlesticks or a line?"), and it already produces the
 * answer options — they used to die inside the tool's text, leaving the one
 * moment the Copilot is actually waiting on the user with nothing to click.
 */
export interface CopilotAsk {
  question: string
  options: string[]
  /** Exact option the user picked — stays checked in the timeline after the turn. */
  selected?: string
}

/**
 * A server run asking the app window to carry something out (an app tool, a tool that
 * needs the live app, or the user's yes). Rides on the tool step as a progress patch, so
 * it reaches the attached tab as a frame AND every device through the run's checkpoint
 * mirror — but only the tab named by `originTab` acts on it. Cleared (null) when the
 * server stops waiting.
 */
export interface CopilotBrowserCall {
  /** Unique per ask within the run (a tool may ask more than once: confirm, then act). */
  callId: string
  runId: string
  /** The tool to run through the tab's own executor, or '__confirm'. */
  name: string
  input: Record<string, unknown>
  originTab: string
  /** The server wrote the layout at this revision first: wait until the tab has it. */
  afterRev?: number
  /** Epoch ms after which the server no longer waits. */
  deadline: number
}

/** A live patch the executor pushes onto a running tool step (see makeCopilotExecutor). */
export interface CopilotToolProgress {
  build?: CopilotBuildRef
  ask?: CopilotAsk
  /** null clears it. */
  browserCall?: CopilotBrowserCall | null
}

/** One sub-agent session of a Copilot crew: the board's lane data plus the lane's own
 *  timeline, recorded by the same reducer as the main turn. */
export interface CopilotCrewLane extends CrewLane {
  events: CopilotEvent[]
}

/** The crew a `run_agents` step directs (rides on that tool event). */
export interface CopilotCrew extends CrewMeta {
  lanes: CopilotCrewLane[]
}

/**
 * The crew's wire/reducer operations. The server run streams them as `crew` frames, the
 * browser engine calls them directly, and createCopilotEventRecorder applies them — one
 * reducer, so a crew painted live, mirrored from another device, or reloaded from the
 * conversation doc looks the same.
 */
export type CopilotCrewOp =
  | { op: 'start', crew: CopilotCrew }
  /** A LoopEvent from lane `lane`'s own agent loop. */
  | { op: 'event', lane: string, ev: LoopEvent }
  /** A tool-progress patch on one of the lane's own steps (a widget it builds). */
  | { op: 'progress', lane: string, useId: string, patch: CopilotToolProgress }
  | { op: 'meta', lane: string, meta: Partial<Omit<CopilotCrewLane, 'id' | 'events'>> }
  | { op: 'end', endedAt: number }

/**
 * One node in an assistant turn's timeline — the GitHub-thread of everything the
 * Copilot did: its reasoning, each web search, each tool/connection/action, the
 * answer prose, and any refusal/error.
 */
export type CopilotEvent =
  | { id: string, type: 'thinking', text: string, done?: boolean }
  | { id: string, type: 'text', text: string, done?: boolean }
  | {
      id: string
      type: 'tool'
      useId: string
      name: string
      /** UI category → icon (search/db/market/social/vector/account/widget/build/trade/…). */
      kind: string
      /** Human title for the step, e.g. `clickhouse.query`. */
      title: string
      input?: Record<string, unknown>
      status: CopilotStepStatus
      resultText?: string
      meta?: unknown
      startedAt: number
      durationMs?: number
      /** Set while this step is generating a widget — the card renders the code
       *  window instead of the raw tool input. */
      build?: CopilotBuildRef
      /** The step came back with a question; the timeline renders its answers as
       *  buttons under the card. */
      ask?: CopilotAsk
      /** Set on a `run_agents` step: the crew it directs, every lane's session in it. */
      crew?: CopilotCrew
      /** A server run is waiting on this tab to carry something out (see
       *  CopilotBrowserCall). Transient: cleared as soon as the server stops waiting. */
      browserCall?: CopilotBrowserCall
    }
  | {
      id: string
      type: 'search'
      useId: string
      query?: string
      status: CopilotStepStatus
      results?: CopilotSearchResult[]
      error?: string
      startedAt: number
    }
  | { id: string, type: 'refusal', text?: string }
  | { id: string, type: 'auth_gate' }
  /** `code` is set by the server run engine — a machine-readable reason the client
   *  translates; `message` is the fallback wording when no translation applies. */
  | { id: string, type: 'error', message: string, code?: string }
  /** The run was cut off before it settled (e.g. the page reloaded). Any widgets it
   *  had started building finish server-side and appear on the canvas. */
  | { id: string, type: 'interrupted' }

/**
 * The replacement for a run of older turns that were folded into one summary.
 *
 * Rides on a `role: 'user'` message with no `parts` — user so it is always a legal
 * `messages[0]`, and partless so nothing that reads the first user turn's text (the
 * conversation title, the tab label) ever picks the summary up as the user's opening
 * message. buildHistory sends `text` in place of everything it replaced; the timeline
 * renders it as a card rather than a bubble.
 */
export interface CopilotSummary {
  /** The model-written summary — this IS the compacted history from here on. */
  text: string
  /** How many messages it stands in for. */
  droppedMessages: number
  /** Estimated prompt size before and after the fold, for the card's "42k → 3k". */
  tokensBefore: number
  tokensAfter: number
  at: number
  /** True when the 95% threshold triggered it rather than the user. */
  auto?: boolean
}

export interface CopilotMessage {
  id: string
  role: 'user' | 'assistant'
  /** User turns: typed text + attachments. */
  parts?: CopilotPart[]
  /** User turns the user SPOKE to Kwami (the text is the transcript). */
  via?: 'voice'
  /** User turns: the app as it stood when this turn was sent (appStateSummary) —
   *  hidden in the UI, replayed to the model as an <app_state> block so the history
   *  re-sends byte-identically and the prompt cache holds. */
  context?: string
  /** Set on the synthetic turn that replaced compacted history (see CopilotSummary). */
  summary?: CopilotSummary
  /** Assistant turns: the ordered timeline of steps. */
  events?: CopilotEvent[]
  status?: CopilotStepStatus
  createdAt?: number
  /** Tokens this assistant turn spent, across every round of its tool loop. Absent
   *  on turns that predate usage accounting (and on turns that spent nothing). */
  usage?: TokenUsage
  /** Wall-clock the turn took, from send to settled (ms) — the whole loop, not one
   *  round, so it's what the user actually waited. */
  durationMs?: number
  /** Set on an assistant turn that was executed as a durable server run — the
   *  `copilot_runs` row id (see ~/copilot/copilotRun.ts). */
  runId?: string
}

/** A persisted conversation (History tab). */
export interface CopilotConversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: CopilotMessage[]
  /** Reasoning dial active for this thread (restored when reopened). */
  reasoningLevel?: CopilotReasoningLevel
  /** Cumulative tokens consumed across every turn in this thread. */
  usage?: TokenUsage
}

export function copilotUid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

/** Lucide icon for a tool "kind" (the timeline node dot). */
export function copilotKindIcon(kind: string): string {
  switch (kind) {
    case 'search': return 'i-lucide-globe'
    case 'db': return 'i-lucide-database'
    case 'market': return 'i-lucide-candlestick-chart'
    case 'social': return 'i-lucide-megaphone'
    case 'vector': return 'i-lucide-network'
    case 'account': return 'i-lucide-wallet'
    case 'widget': return 'i-lucide-layout-dashboard'
    case 'link': return 'i-lucide-link'
    case 'build': return 'i-lucide-sparkles'
    case 'trade': return 'i-lucide-arrow-left-right'
    case 'crew': return 'i-lucide-users'
    case 'plug': return 'i-lucide-plug'
    case 'app': return 'i-lucide-app-window'
    case 'look': return 'i-lucide-scan-eye'
    case 'bell': return 'i-lucide-bell'
    default: return 'i-lucide-wrench'
  }
}

/** Extract the host from a URL for a compact source label. */
export function copilotUrlHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Merge consecutive text blocks into one answer node (API often splits markdown).
 *  Finished reasoning blocks with no text are dropped: the 5.5 models think even when
 *  asked not to, and their "omitted" display streams empty thinking blocks. */
export function mergeCopilotEventsForDisplay(events: CopilotEvent[]): CopilotEvent[] {
  const out: CopilotEvent[] = []
  for (const ev of events) {
    if (ev.type === 'thinking' && ev.done && !ev.text.trim()) continue
    const prev = out[out.length - 1]
    if (ev.type === 'text' && prev?.type === 'text') {
      out[out.length - 1] = {
        ...prev,
        text: prev.text + ev.text,
        done: ev.done ?? prev.done
      }
    } else {
      out.push({ ...ev })
    }
  }
  return out
}

/** Tidy common markdown glitches before rendering assistant answers. */
export function normalizeCopilotMarkdown(text: string): string {
  return text
    .replace(/^\s*-\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Concatenate all text produced in an assistant turn (for history + auto-title). */
export function assistantText(msg: CopilotMessage): string {
  return (msg.events ?? [])
    .filter((e): e is Extract<CopilotEvent, { type: 'text' }> => e.type === 'text')
    .map((e) => e.text)
    .join('')
    .trim()
}
