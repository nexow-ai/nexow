// @vitest-environment node
//
// send() — how ONE widget-builder turn settles, and specifically how it settles when
// it goes wrong.
//
// Runs in the node environment: every collaborator is mocked, so nothing here needs a
// Nuxt app, and booting one for it costs minutes of Vite compile under suite contention.
// The two auto-imports send() does reach are handled where they land — `useAuth` inside
// authorStamp(), which already tolerates having no Nuxt context, and `$fetch`, stubbed
// below.
//
// Every failure mode here shares a shape: the turn appends a `pending: true` assistant
// placeholder BEFORE any work starts, so the panel already shows a bubble. Whatever
// happens next must resolve that bubble into something the user can read and act on.
// The two ways it historically didn't:
//
//   * the turn came back EMPTY — no prose, no code — and was settled as an ordinary
//     success, i.e. a blank bubble with a duration under it, no error and no Retry;
//   * the turn threw while being ASSEMBLED (before the request left), which escaped
//     send() entirely and stranded `pending: true` forever. That is worse than it
//     looks: hydrate() treats a local pending turn as owning the thread, so from then
//     on no store ping, no remote update and no finished background build could repair
//     the panel — only a full reload.
//
// The AI layer is the seam: `ai.chat` is a controllable stand-in, and everything it
// depends on (versions, connections, prefs, attachments, persistence) is mocked to the
// smallest thing that keeps send() honest.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { effectScope } from 'vue'
import type { WidgetChatMessage } from '~/widgets/db'

// vi.hoisted runs BEFORE imports, so this holds plain values only; the reactive state
// is built inside the mock factories (which run after `vue` is importable).
const h = vi.hoisted(() => ({
  /** What ai.chat resolves with (or throws, when `throws` is set). */
  reply: {
    text: 'built it',
    code: null as string | null,
    files: null as { path: string; code: string }[] | null,
    usage: null,
    thinking: '',
    actions: [] as unknown[]
  },
  /** Every commitGeneratedCode call, in order. */
  commits: [] as Record<string, unknown>[],
  /** Continued builds the chat asked this tab to drive. */
  driven: [] as { widgetId: string; jobId: string }[],
  throws: null as unknown,
  /** Text streamed through onText BEFORE the turn ends — what is on screen when the
   *  user reaches for Stop. */
  streamText: '' as string,
  /** A user Stop: the request is aborted, so the AI layer settles idle and error-FREE.
   *  Distinct from `throws`, which also records an AI error (a real failure). */
  aborted: false,
  /** Make context assembly explode, to reach the assembly-failure path. */
  breakContext: false,
  /** Make turn BUILDING explode — the window that used to be outside the try. */
  breakTurnBuild: false,
  /** Make the pre-flight version read explode — before anything is on screen. */
  breakRefresh: false,
  /** Make persistence explode SYNCHRONOUSLY (a rejected promise is already handled). */
  breakPersist: false,
  /** Threads handed to setWidgetChat, newest last. */
  persisted: [] as WidgetChatMessage[][],
  /** Called by the useWidgetBuildJobs mock's refresh(): tests override this to simulate
   *  the async build-job mirror catching up (or not) while send()'s catch is racing it. */
  refreshBuilds: async (_builds: { value: Record<string, unknown> }, _userId: string) => {},
  // ── compaction ──
  /** Every transcript handed to the summariser, in order. */
  compactions: [] as string[],
  /** What the summariser "writes". Empty = a fold that produced nothing. */
  summaryText: 'Earlier: the user wanted a BTC candles widget on binance.',
  /** Make the summariser reject as an abort (the user pressed Stop mid-fold). */
  compactAborts: false,
  /** The request the last turn actually assembled. */
  lastApiMessages: [] as unknown[],
  /** Every cache pre-warm the AI layer was asked for, in order. */
  prewarms: [] as unknown[],
  /** The per-turn flags each ai.chat call carried. */
  chatCalls: [] as { plan?: boolean; mentionedFiles?: string[]; resume?: unknown }[],
  /** What the turn builder was asked to put in the prompt, per send. */
  turnParts: [] as { plan?: boolean; mentionedFiles?: string[]; batch?: number }[],
  /** The agent mode (Turbo) each ai.chat call carried. */
  teams: [] as (string | undefined)[],
  /** Holds a turn in context assembly (the venue-brief read) until resolved. */
  briefsGate: null as Promise<void> | null,
  /** The live timeline + reasoning the AI layer holds when a turn THROWS (it settles the
   *  timeline on the way out); null = it streamed nothing. */
  liveOnThrow: null as unknown[] | null,
  /** The build-jobs `resume` (Retry continuing a saved build): true = it continues. */
  resume: async (_widgetId: string, _turnId: string): Promise<boolean> => false,
  resumed: [] as { widgetId: string; turnId: string }[]
}))

/** Cloud-mode flag and the signed-in user id, both controllable per test — the
 *  mirror-refresh race (Fix 2) only runs in cloud mode with a known user. */
const syncMode = vi.hoisted(() => ({ cloud: false }))
const authState = vi.hoisted(() => ({ userId: '' }))

// The shared per-widget state. In the real app useWidgetChat and useWidgetAI reach the
// SAME refs through this module, which is what makes send()'s "did the user press
// Stop?" heuristic (AI idle + no AI error) meaningful — so the fake shares them too.
vi.mock('~/composables/codegen/useWidgetGeneration', async () => {
  const { ref } = await import('vue')
  const chatMessages = ref<WidgetChatMessage[]>([])
  const generating = ref(false)
  const error = ref<string | null>(null)
  // The live turn's id is shared per-widget state (not a composable-local variable), so
  // Stop can still name the turn after the panel remounts mid-build.
  const activeTurnId = ref<string | null>(null)
  // The live reasoning feed. Shared for the same reason as the rest: a turn the user
  // STOPS keeps the reasoning gathered so far, which send() reads from here.
  const thinking = ref('')
  // The live timeline (events) + what the recorder settles into the message.
  const events = ref<unknown[]>([])
  return { useWidgetGeneration: () => ({ chatMessages, generating, error, activeTurnId, thinking, events }) }
})

vi.mock('~/composables/codegen/useWidgetAI', async () => {
  const gen = await import('~/composables/codegen/useWidgetGeneration')
  const shared = gen.useWidgetGeneration('w') as {
    generating: { value: boolean }
    error: { value: string | null }
    events: { value: unknown[] }
    thinking: { value: string }
  }
  return {
    sanitizeCode: (c: string) => c,
    useWidgetAI: () => ({
      generating: shared.generating,
      error: shared.error,
      async chat(opts: { onText?: (full: string) => void, apiMessages?: unknown[], plan?: boolean, mentionedFiles?: string[], resume?: unknown, team?: string }) {
        h.lastApiMessages = opts.apiMessages ?? []
        h.chatCalls.push({ plan: opts.plan, mentionedFiles: opts.mentionedFiles, resume: opts.resume })
        h.teams.push(opts.team)
        shared.generating.value = true
        try {
          if (h.streamText) opts.onText?.(h.streamText)
          // A user Stop: the fetch is aborted, so the AI layer ends idle with no error
          // recorded — which is exactly what send()'s cancel heuristic keys on.
          if (h.aborted) throw new Error('The operation was aborted')
          if (h.throws) {
            if (h.liveOnThrow) {
              shared.events.value = h.liveOnThrow
              shared.thinking.value = 'reasoning so far'
            }
            shared.error.value = h.throws instanceof Error ? h.throws.message : String(h.throws)
            throw h.throws
          }
          return h.reply
        } finally {
          shared.generating.value = false
        }
      },
      abort: vi.fn(),
      prewarm: vi.fn(async (input: unknown) => {
        h.prewarms.push(input)
        return null
      })
    })
  }
})

vi.mock('~/composables/widgets/useWidgetVersions', async () => {
  const { ref } = await import('vue')
  return {
    useWidgetVersions: () => ({
      refresh: vi.fn(async () => {
        if (h.breakRefresh) throw new Error('IndexedDB read failed')
      }),
      // A compiled (source-less) copy refuses turns outright — not what's under test here.
      readOnly: ref(false),
      activeVersion: ref(null),
      commitGeneratedCode: vi.fn(async (args: Record<string, unknown>) => { h.commits.push(args) }),
      record: ref(null),
      history: ref([]),
      isFirstPrompt: ref(false),
      restore: vi.fn(),
      generateTitle: vi.fn()
    })
  }
})

// One shared prefs ref, so a case can turn Turbo on or switch the queue to Parallel.
const chatPrefs = vi.hoisted(() => ({ ref: null as null | { value: Record<string, unknown> } }))
vi.mock('~/composables/widgets/useWidgetChatPrefs', async () => {
  const { ref } = await import('vue')
  chatPrefs.ref = ref({ reasoningLevel: 'balanced', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] })
  return {
    useWidgetChatPrefs: () => ({ prefs: chatPrefs.ref })
  }
})

vi.mock('~/composables/widgets/useWidgetBuildJobs', async () => {
  const { ref } = await import('vue')
  const builds = ref({} as Record<string, unknown>)
  return {
    useWidgetBuildState: () => builds,
    useWidgetBuildJobs: () => ({
      refresh: (userId: string) => h.refreshBuilds(builds, userId),
      drive: (widgetId: string, jobId: string) => h.driven.push({ widgetId, jobId }),
      stopDriving: () => {},
      resume: (widgetId: string, turnId: string) => {
        h.resumed.push({ widgetId, turnId })
        return h.resume(widgetId, turnId)
      }
    }),
    markWidgetTurnSettled: (id: string) => settledTurns.push(id)
  }
})
/** Turns the chat declared finished-and-committed, so their job row stops gating the
 *  composer while its ack is still in flight. */
const settledTurns: string[] = []

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    providerInfo: () => {
      if (h.breakContext) throw new Error('providers unavailable')
      return []
    },
    connectedVenueBriefs: async () => [],
    connectedVenueDocs: () => [],
    venueBriefs: async () => {
      if (h.briefsGate) await h.briefsGate
      return []
    },
    venueDocs: () => []
  })
}))

vi.mock('~/composables/widgets/useWidgetChatAttachments', async () => {
  const { ref } = await import('vue')
  return {
    attachmentBlocks: () => [],
    toChatAttachment: (a: unknown) => a,
    useWidgetChatAttachments: () => ({ staged: ref([]), clear: vi.fn(), restage: vi.fn() })
  }
})

vi.mock('~/codegen/widgetPrompt', () => ({
  WIDGET_CHAT_SYSTEM: 'SYSTEM',
  WIDGET_SUMMARY_SYSTEM: 'SUMMARY SYSTEM',
  WIDGET_SUMMARY_MAX_TOKENS: 1500,
  buildChatTurnParts: (opts: { plan?: boolean; mentionedFiles?: string[]; batch?: number }) => {
    // The turn-building window: the turn builder, recentIssues and attachmentBlocks all
    // ran here, outside any try that could resolve the placeholder.
    if (h.breakTurnBuild) throw new Error('prompt assembly blew up')
    h.turnParts.push({ plan: opts.plan, mentionedFiles: opts.mentionedFiles, ...(opts.batch ? { batch: opts.batch } : {}) })
    return { stable: 'STABLE CONTEXT', volatile: 'BUILT TURN' }
  },
  parseAssistantOptions: (text: string) => ({ content: text, options: [] }),
  lintWidgetCode: () => []
}))

vi.mock('~/composables/codegen/useAnthropicStream', () => ({
  summarizeWidgetChat: vi.fn(async (opts: { transcript: string, signal?: AbortSignal }) => {
    h.compactions.push(opts.transcript)
    // Honour the signal like the real fetch does — the caller distinguishes "the user
    // pressed Stop" from "the fold failed" by asking its own controller, so a mock that
    // rejected on its own would exercise the wrong branch.
    if (h.compactAborts) {
      await new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new Error('The operation was aborted')
    }
    return { summary: h.summaryText, usage: null }
  })
}))

/** 'platform' (credits, server-side job) or 'private' (the user's own key, loop in the tab). */
const apiMode = vi.hoisted(() => ({ value: 'platform' }))
vi.mock('~/composables/codegen/useApiKey', async () => {
  const { ref } = await import('vue')
  return { useApiKey: () => ({ model: ref('claude-sonnet-4-6'), mode: ref(apiMode.value) }) }
})
/** This device's saved work of BYOK turns (see ~/widgets/buildResume), by turn id. */
const localResume = vi.hoisted(() => ({ saved: new Map<string, Record<string, unknown>>() }))
vi.mock('~/widgets/buildResume', () => ({
  hasLocalBuildResume: (turnId?: string) => !!turnId && localResume.saved.has(turnId),
  loadLocalBuildResume: async (_w: string, turnId: string) => localResume.saved.get(turnId) ?? null
}))

vi.mock('~/composables/account/useUsage', () => ({ recordUsage: vi.fn(async () => {}) }))

vi.mock('~/connections/connectionCatalog', () => ({ getVenue: () => undefined }))

vi.mock('~/widgets/db', () => ({
  getVersionLogs: async () => [],
  // NOT `async`: a synchronous throw is the case that matters. An async rejection is
  // already handled by persist()'s .catch(); a sync throw skips it entirely.
  setWidgetChat: vi.fn((_id: string, chat: WidgetChatMessage[]) => {
    if (h.breakPersist) throw new TypeError('store handle is closed')
    h.persisted.push(chat)
    return Promise.resolve()
  })
}))

vi.mock('~/sync/outbox', () => ({ flushOutbox: async () => true, flushWidgetOutbox: async () => true }))
vi.mock('~/sync/mode', () => ({ isCloudMode: () => syncMode.cloud }))
vi.mock('~/composables/widgets/useWidgetThread', () => ({ hydrateWidgetThread: vi.fn(async () => {}) }))
vi.mock('~/composables/account/useAuth', async () => {
  const { computed } = await import('vue')
  return { useAuth: () => ({ userId: computed(() => authState.userId), profile: computed(() => null) }) }
})

import { ensureQueueKeeper, hasQueueKeeper, useWidgetChat } from '~/composables/widgets/useWidgetChat'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { AiStreamInterruptedError, AiUnavailableError, BuildContinuesError, InsufficientCreditsError } from '~/codegen/credits'

const WID = 'widget-1'
const shared = useWidgetGeneration(WID) as unknown as {
  chatMessages: { value: WidgetChatMessage[] }
  generating: { value: boolean }
  error: { value: string | null }
  thinking: { value: string }
}
const chat = () => useWidgetChat(() => WID)
const thread = () => shared.chatMessages.value
/** The persistence spy, for asserting a fold persists as a REPLACE. */
const setWidgetChatMock = vi.mocked((await import('~/widgets/db')).setWidgetChat)
/** Silence the console for a case that is SUPPOSED to log, and restore after. */
async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try { return await run() } finally { warn.mockRestore() }
}
const assistant = () => thread().find((m) => m.role === 'assistant')

beforeEach(() => {
  shared.chatMessages.value = []
  shared.generating.value = false
  shared.error.value = null
  shared.thinking.value = ''
  h.throws = null
  h.streamText = ''
  h.aborted = false
  h.breakContext = false
  h.breakTurnBuild = false
  h.breakRefresh = false
  h.breakPersist = false
  h.persisted = []
  h.reply = { text: 'built it', code: null, files: null, usage: null, thinking: '', actions: [] }
  h.commits = []
  h.driven = []
  h.refreshBuilds = async () => {}
  h.compactions = []
  h.chatCalls = []
  h.turnParts = []
  h.teams = []
  chatPrefs.ref!.value = { reasoningLevel: 'balanced', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] }
  h.briefsGate = null
  h.liveOnThrow = null
  apiMode.value = 'platform'
  localResume.saved.clear()
  h.resume = async () => false
  h.resumed = []
  h.summaryText = 'Earlier: the user wanted a BTC candles widget on binance.'
  h.compactAborts = false
  // Composer state is module-level per widget: start every case clean.
  const c = chat()
  c.takeQueue()
  c.setMode('build')
  c.clearNotes()
  h.lastApiMessages = []
  h.prewarms = []
  syncMode.cloud = false
  authState.userId = ''
  useWidgetBuildState().value = {}
  settledTurns.length = 0
  vi.stubGlobal('$fetch', vi.fn(async () => ({})))
})

describe('useWidgetChat.send — a turn that answers', () => {
  it('settles the placeholder with the reply', async () => {
    await chat().send('a BTC chart')
    expect(assistant()).toMatchObject({ content: 'built it', pending: false })
    expect(assistant()!.error).toBeFalsy()
  })

  // A finished turn's job row stays 'running' until the ack lands — deliberately, so
  // 'done' can mean "someone durably has this". But "a job is mirrored and nothing is
  // streaming" IS the background-build state, which disables the composer: every
  // successful build used to lock the widget it had just built, and permanently whenever
  // the ack was skipped (the outbox flush failing is enough). The turn is declared settled
  // as soon as its result is committed here, which is what releases the composer.
  it('declares the turn settled the moment its result is committed, ahead of the ack', async () => {
    await chat().send('a BTC chart')
    const turnId = thread().find((m) => m.role === 'user')?.turnId
    expect(turnId).toBeTruthy()
    expect(settledTurns).toContain(turnId)
  })

  it('declares an ASK turn settled too — nothing is left running for it either', async () => {
    h.reply = { text: 'Which exchange?', code: null, files: null, usage: null, thinking: '', actions: [] }
    await chat().send('a chart')
    expect(settledTurns).toHaveLength(1)
  })

  it('leaves a FAILED turn alone: its job really may still be re-run for the user', async () => {
    h.throws = new AiStreamInterruptedError()
    await chat().send('Build it')
    expect(settledTurns).toHaveLength(0)
  })
})

// A LONG BUILD's first slice ended and the turn goes on server-side from its checkpoint.
// It must never be committed from this slice's partial output, never painted as a
// failure, and never left as an "interrupted" card: the tab follows the job and drives it.
describe('useWidgetChat.send — a build that continues in a new slice', () => {
  it('commits nothing, shows no error, mirrors the job at once and drives its next slice', async () => {
    h.reply = { text: 'half', code: 'export async function render() {}', files: null, usage: null, thinking: '', actions: [] }
    h.throws = new BuildContinuesError('job-9')

    await expect(chat().send('a full trading terminal')).resolves.toBeNull()

    expect(h.commits).toHaveLength(0)
    // The pending bubble is handed to the background build; no error card replaces it.
    expect(thread().some((m) => m.role === 'assistant' && (m.error || m.interrupted))).toBe(false)
    expect(thread().find((m) => m.role === 'user')).toMatchObject({ content: 'a full trading terminal' })
    expect(useWidgetBuildState().value[WID]).toMatchObject({ jobId: 'job-9', status: 'running', phase: 'continuing' })
    expect(h.driven).toEqual([{ widgetId: WID, jobId: 'job-9' }])
    // Not "settled" here — the server owns the outcome from now on.
    expect(settledTurns).toHaveLength(0)
  })
})

// Stop is pressed BECAUSE there is an answer on screen. Retracting the turn — which is
// the right thing for a bubble that never said anything — took away the very text the
// user had just read, and the prompt that produced it with it.
describe('useWidgetChat.send — a turn the user stops', () => {
  it('keeps the half-written reply and says it was stopped', async () => {
    h.streamText = 'I would start from the hourly forecast endpoint and'
    h.aborted = true

    await expect(chat().send('a weather widget')).resolves.toBeNull()

    expect(assistant()).toMatchObject({
      content: 'I would start from the hourly forecast endpoint and',
      pending: false,
      stopped: true,
      retryable: true
    })
  })

  it('keeps the prompt that produced it, so the turn can be picked back up', async () => {
    h.streamText = 'partial answer'
    h.aborted = true
    await chat().send('a weather widget')

    expect(thread().filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['a weather widget'])
  })

  it('keeps the reasoning it had gathered', async () => {
    h.streamText = 'partial answer'
    h.aborted = true
    shared.thinking.value = 'Checking which endpoint gives hourly data.'
    await chat().send('a weather widget')

    expect(assistant()!.thinking).toBe('Checking which endpoint gives hourly data.')
  })

  it('persists it, so a reload still shows the answer and why it ends there', async () => {
    h.streamText = 'partial answer'
    h.aborted = true
    await chat().send('a weather widget')

    const last = h.persisted.at(-1)!
    expect(last.find((m) => m.role === 'assistant')).toMatchObject({
      content: 'partial answer',
      stopped: true
    })
  })

  // Nothing said yet: a blank bubble is worse than no bubble, so the turn still goes.
  it('still retracts a turn stopped before the model said anything', async () => {
    h.aborted = true
    await chat().send('a weather widget')

    expect(thread()).toEqual([])
  })

  // Clearing the mirror alone lasted until the next refresh read the row — still 'running'
  // until the cancel lands, or parked for its next slice if the disconnect beat it — and
  // locked the widget on it again (and this tab then drove the slice). Stop settles the turn.
  it('settles the stopped turn, so its job row cannot lock the widget again', async () => {
    h.streamText = 'partial answer'
    h.aborted = true
    const c = chat()
    await c.send('a weather widget')
    const turnId = thread().find((m) => m.role === 'user')!.turnId!
    settledTurns.length = 0
    const builds = useWidgetBuildState()
    builds.value = { ...builds.value, [WID]: { jobId: 'job-bg', status: 'running', phase: 'continuing', updatedAt: Date.now() } }

    c.stop()

    expect(settledTurns).toEqual([turnId])
    expect(builds.value[WID]).toBeUndefined()
  })
})

describe('useWidgetChat.send — a turn that comes back empty', () => {
  // The exact shape of the reported break: sub-second turn, blank bubble, a duration
  // under it, no error, no Retry, composer idle. It was settled as a SUCCESS.
  it('marks it a retryable empty reply instead of a blank successful bubble', async () => {
    h.reply = { text: '', code: null, files: null, usage: null, thinking: '', actions: [] }
    await chat().send('Build it')

    expect(assistant()).toMatchObject({
      content: '',
      pending: false,
      error: true,
      retryable: true,
      emptyReply: true
    })
    // No duration is stamped: pricing a turn is what marked it settled-and-fine.
    expect(assistant()!.durationMs).toBeUndefined()
  })

  it('keeps the user message, so Retry has something to resend', async () => {
    h.reply = { text: '   ', code: null, files: null, usage: null, thinking: '', actions: [] }
    await chat().send('Build it')
    expect(thread().filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['Build it'])
  })

  it('a turn with CODE but no prose is a real build, not an empty reply', async () => {
    h.reply = { text: '', code: 'export async function render(){}', files: null, usage: null, thinking: '', actions: [] }
    const res = await chat().send('Build it')
    expect(res).toEqual({ builtVersion: true })
    expect(assistant()!.emptyReply).toBeUndefined()
  })

  // A multi-file build comes back as a tree, and the tree is what gets committed — with
  // every .js file sanitized, since commitFields takes the entry from `files` and a cleaned
  // `code` string on the side never reached storage.
  it('commits a build\'s whole file tree, sanitized per file', async () => {
    h.commits = []
    const entry = "import { a } from './lib/a.js'\nexport async function render(ctx){ ctx.mount.textContent = a }"
    h.reply = {
      text: 'Split the helper out.',
      code: entry,
      files: [{ path: 'lib/a.js', code: '```js\nexport const a = 1\n```' }, { path: 'index.js', code: entry }],
      usage: null,
      thinking: '',
      actions: []
    }
    await chat().send('split it')
    expect(h.commits).toHaveLength(1)
    expect(h.commits[0]).toMatchObject({
      code: entry,
      files: [{ path: 'lib/a.js', code: 'export const a = 1' }, { path: 'index.js', code: entry }]
    })
  })

  it('re-types a transport interruption as the same readable card', async () => {
    h.throws = new AiStreamInterruptedError()
    await chat().send('Build it')
    expect(assistant()).toMatchObject({ error: true, retryable: true, emptyReply: true })
  })

  // A build cut off half-way: commits nothing, and says it was cut off — not "the AI said
  // nothing", which is what the empty-reply card claims.
  it('a build cut off half-way commits nothing and says so', async () => {
    h.throws = new AiStreamInterruptedError(true)
    await chat().send('Build it')
    expect(h.commits).toHaveLength(0)
    expect(assistant()).toMatchObject({ error: true, retryable: true })
    expect(assistant()!.emptyReply).toBeUndefined()
    expect(assistant()!.errorDetail).toMatch(/cut off/i)
  })

  it('still distinguishes a provider outage, which has its own wording', async () => {
    h.throws = new AiUnavailableError()
    await chat().send('Build it')
    expect(assistant()).toMatchObject({ error: true, retryable: true, aiUnavailable: true })
    expect(assistant()!.emptyReply).toBeUndefined()
  })

  it('says the user is out of credits instead of blaming their connection', async () => {
    // The builder was the only AI surface with no branch for this, so a 402 fell through
    // to the generic transport card — "Couldn't reach the AI, check your connection" —
    // which named the wrong cause and hid the only fix (top up / bring your own key).
    h.throws = new InsufficientCreditsError(0)
    await chat().send('Build it')
    expect(assistant()).toMatchObject({ error: true, retryable: true, needCredits: true })
    expect(assistant()!.aiUnavailable).toBeUndefined()
  })
})

describe('useWidgetChat.send — an unclassified transport failure', () => {
  it('never leaks the raw exception text into the card', async () => {
    h.throws = new TypeError('Failed to fetch')
    await chat().send('Build it')
    expect(assistant()).toMatchObject({ content: '', error: true, retryable: true })
    expect(assistant()!.errorDetail).toBeUndefined()
  })

  it('keeps what a server-side failure said instead of blaming the connection', async () => {
    // The route keeps the message of a failure it could not classify (aiErrorFrame's last
    // branch); dropping it here made a server 400/500 read as "check your connection".
    h.throws = new Error('Request body too large')
    await chat().send('Build it')
    expect(assistant()).toMatchObject({ content: '', error: true, retryable: true, errorDetail: 'Request body too large' })
  })
})

// A build that worked for an hour and THEN failed used to come back as one red card: the
// error branches painted `content: ''` over the turn and kept nothing. The work stays.
describe('useWidgetChat.send — a failed turn keeps the work it did', () => {
  const work = [
    { id: 't1', type: 'thinking', text: 'plan the city', done: true },
    { id: 'w1', type: 'tool', name: 'write_file', input: { path: 'lib/city.js' }, status: 'done' },
    { id: 'x1', type: 'text', text: 'Writing the city now…', done: true }
  ]

  it('keeps the timeline and the reasoning on the failure card, and marks it resumable', async () => {
    h.liveOnThrow = work
    h.throws = new Error('the model could not be reached')
    await chat().send('a crypto punk city')
    expect(assistant()).toMatchObject({
      content: '',
      error: true,
      retryable: true,
      resumable: true,
      errorDetail: 'the model could not be reached',
      events: work,
      thinking: 'reasoning so far'
    })
    // …and that is what is stored, not just what is on screen.
    expect(h.persisted.at(-1)!.find((m) => m.role === 'assistant')).toMatchObject({ events: work, resumable: true })
  })

  it('keeps it on every flavour of failure card', async () => {
    for (const err of [new AiUnavailableError(), new InsufficientCreditsError(0), new AiStreamInterruptedError()]) {
      shared.chatMessages.value = []
      h.liveOnThrow = work
      h.throws = err
      await chat().send('a crypto punk city')
      expect(assistant()).toMatchObject({ error: true, events: work, thinking: 'reasoning so far' })
    }
  })

  it('never dresses a turn that never started in the previous turn\'s rows', async () => {
    const stale = useWidgetGeneration(WID) as unknown as { events: { value: unknown[] } }
    stale.events.value = work
    shared.thinking.value = 'an older turn'
    h.breakTurnBuild = true
    await quietly(() => chat().send('a crypto punk city'))
    expect(assistant()!.events).toBeUndefined()
    expect(assistant()!.thinking).toBeUndefined()
  })
})

describe('useWidgetChat.retry — continue, never start over', () => {
  const failedThread = (): WidgetChatMessage[] => [
    { id: 'u1', role: 'user', content: 'a crypto punk city', turnId: 'turn-1' },
    { id: 'a1', role: 'assistant', content: '', error: true, retryable: true, resumable: true, turnId: 'turn-1' }
  ]

  it('continues the saved build: no new request, the failed card makes way for it', async () => {
    shared.chatMessages.value = failedThread()
    h.resume = async () => true
    await chat().retry()
    expect(h.resumed).toEqual([{ widgetId: WID, turnId: 'turn-1' }])
    expect(h.chatCalls).toHaveLength(0)
    expect(thread().map((m) => m.id)).toEqual(['u1'])
    // Stored as a REPLACE, so the failed card's doc is tombstoned rather than resurrected.
    expect(setWidgetChatMock).toHaveBeenLastCalledWith(WID, [expect.objectContaining({ id: 'u1' })], { replace: true })
  })

  it('sends the request again only when there is nothing to continue', async () => {
    shared.chatMessages.value = failedThread()
    h.resume = async () => false
    await chat().retry()
    expect(h.resumed).toHaveLength(1)
    expect(h.chatCalls).toHaveLength(1)
    expect(thread().filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['a crypto punk city'])
  })

  // The user's OWN key: the loop ran in this tab and saved its work on this device.
  it('continues a BYOK turn from the work this device saved: its exact request, resumed', async () => {
    apiMode.value = 'private'
    const saved = { widgetId: WID, turnId: 'turn-1', apiMessages: [{ role: 'user', content: 'THE ORIGINAL REQUEST' }], loop: { rounds: 3 }, files: [], events: [], thinking: '' }
    localResume.saved.set('turn-1', saved)
    shared.chatMessages.value = failedThread()
    await chat().retry()
    expect(h.resumed).toHaveLength(0) // no server job to ask
    expect(h.chatCalls).toHaveLength(1)
    expect(h.chatCalls[0]!.resume).toBe(saved)
    expect(h.lastApiMessages).toEqual(saved.apiMessages)
    expect(thread().filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['a crypto punk city'])
  })

  it('a BYOK failure card says Retry keeps the work only when this device saved some', async () => {
    apiMode.value = 'private'
    h.liveOnThrow = [{ id: 'x', type: 'text', text: 'Writing…', done: true }]
    h.throws = new Error('the model could not be reached')
    await chat().send('a crypto punk city')
    expect(assistant()!.resumable).toBeUndefined()
    expect(assistant()!.events).toHaveLength(1)
  })

  it('a resume that throws falls back to resending too', async () => {
    shared.chatMessages.value = failedThread()
    h.resume = async () => { throw new Error('offline') }
    await chat().retry()
    expect(h.chatCalls).toHaveLength(1)
  })
})

describe('useWidgetChat.send — the build-job mirror race (cloud mode)', () => {
  // The stall watchdog can throw right after a background resume, before the async
  // build-job mirror (useWidgetBuildJobs.refresh) has caught up — even though a real
  // durable job exists server-side. Painting an error card in that window used to be
  // able to poison the turn's idempotency key (Fix 1) and always looked like a dead end
  // to the user (the actual bug report). The catch now gives the mirror one more,
  // time-boxed chance to answer before deciding.
  it('a late-populated mirror still wins the race: drops the bubble instead of an error card', async () => {
    syncMode.cloud = true
    authState.userId = 'u1'
    h.throws = new AiStreamInterruptedError()
    h.refreshBuilds = async (builds: { value: Record<string, unknown> }) => {
      builds.value = { [WID]: { jobId: 'job-1', status: 'running', phase: 'writing', updatedAt: Date.now() } }
    }
    await chat().send('Build it')
    // The turn is not dead — the background-build UI owns the tail, not an error card.
    expect(assistant()).toBeUndefined()
  })

  it('a refresh that throws still settles safely — no hang, no leaked error, no crash', async () => {
    syncMode.cloud = true
    authState.userId = 'u1'
    h.throws = new AiStreamInterruptedError()
    h.refreshBuilds = async () => { throw new Error('offline') }
    await chat().send('Build it')
    expect(assistant()).toMatchObject({ error: true, retryable: true, emptyReply: true })
  })

  it('outside cloud mode, the mirror is never consulted mid-catch', async () => {
    syncMode.cloud = false
    authState.userId = 'u1'
    const spy = vi.fn(async (builds: { value: Record<string, unknown> }) => {
      builds.value = { [WID]: { jobId: 'job-1', status: 'running', phase: 'writing', updatedAt: Date.now() } }
    })
    h.refreshBuilds = spy
    h.throws = new AiStreamInterruptedError()
    await chat().send('Build it')
    expect(spy).not.toHaveBeenCalled()
    expect(assistant()).toMatchObject({ error: true, retryable: true, emptyReply: true })
  })

  it('skips the refresh round trip entirely when the mirror already says building', async () => {
    syncMode.cloud = true
    authState.userId = 'u1'
    const spy = vi.fn(async () => {})
    h.refreshBuilds = spy
    h.throws = new AiStreamInterruptedError()
    // Pre-populate the mirror as if a prior refresh already caught it.
    useWidgetBuildState().value = { [WID]: { jobId: 'job-1', status: 'running', phase: 'writing', updatedAt: Date.now() } }
    await chat().send('Build it')
    expect(spy).not.toHaveBeenCalled()
    expect(assistant()).toBeUndefined()
  })
})

describe('useWidgetChat.send — a turn that dies before the request leaves', () => {
  // A throw between appending the placeholder and calling ai.chat used to escape
  // send() outright. The bubble stayed `pending: true` forever, and because hydrate()
  // reads a local pending turn as owning the thread, nothing short of a reload could
  // ever repair the panel.
  it('never lets a turn-assembly failure strand the pending placeholder', async () => {
    h.breakTurnBuild = true
    await expect(chat().send('Build it')).resolves.toBeNull()

    const a = assistant()
    expect(a).toBeDefined()
    expect(a!.pending).toBeFalsy()
    expect(a).toMatchObject({ error: true, retryable: true })
  })

  it('does NOT read that failure as a user Stop — the typed message survives', async () => {
    // The cancel heuristic (AI idle + no AI error) is indistinguishable from an
    // assembly failure, and it RETRACTS the turn. Retracting here would silently
    // delete what the user typed.
    h.breakTurnBuild = true
    await chat().send('Build it')
    expect(thread().filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['Build it'])
  })

  it('persists the settled thread, so a reload does not resurrect the pending turn', async () => {
    h.breakTurnBuild = true
    await chat().send('Build it')
    const last = h.persisted.at(-1)!
    expect(last.some((m) => m.pending)).toBe(false)
    expect(last.some((m) => m.role === 'assistant' && m.error)).toBe(true)
  })

  it('survives a pre-flight storage failure — the turn still goes out', async () => {
    // versions.refresh() runs before ANY message is appended. Rejecting there meant the
    // user tapped Send and nothing whatsoever happened: no bubble, no error, no spinner,
    // and their text already cleared from the composer.
    h.breakRefresh = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(chat().send('Build it')).resolves.toEqual({ builtVersion: false })
    warn.mockRestore()
    expect(assistant()).toMatchObject({ content: 'built it', pending: false })
  })

  it('survives a persistence layer that throws synchronously', async () => {
    // persist() runs between appending the placeholder and the try — and again inside
    // send()'s own catch and finally, the two places whose job is to rescue a bad turn.
    h.breakPersist = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(chat().send('Build it')).resolves.toEqual({ builtVersion: false })
    warn.mockRestore()
    expect(assistant()).toMatchObject({ content: 'built it', pending: false })
  })

  it('is TOTAL: no combination of broken collaborators makes send() reject', async () => {
    // The invariant the panel depends on. PromptChat awaits send() from an event
    // handler with no catch, so a rejection is an unhandled promise and a dead UI.
    h.breakRefresh = true
    h.breakPersist = true
    h.breakContext = true
    h.breakTurnBuild = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(chat().send('Build it')).resolves.toBeNull()
    warn.mockRestore()
    expect(assistant()!.pending).toBeFalsy()
  })

  it('degrades through a context-assembly failure rather than failing the turn', async () => {
    // Venue docs are an OPTIMIZATION: a lazy chunk that rejects offline must not cost
    // the user their build.
    h.breakContext = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await chat().send('a BTC chart')
    warn.mockRestore()
    expect(assistant()).toMatchObject({ content: 'built it', pending: false })
  })
})

// ── Compaction ─────────────────────────────────────────────────────────────────
//
// A builder turn re-sends the whole thread on top of ~32k of capability cards and the
// entire current module, so a long conversation quietly raises the price of every new
// question. Compaction folds the older turns into one summary. What matters here: that
// it replaces the right span, that the summary reaches the model as a RECORD rather
// than as something the user asked for, that the code is never what gets dropped, and
// that the ceiling fires by itself without eating the send.

/** A thread of `turns` exchanges, each roughly `chars` long. */
function seedThread(turns = 8, chars = 90_000): WidgetChatMessage[] {
  const msgs: WidgetChatMessage[] = []
  for (let i = 0; i < turns; i++) {
    msgs.push({ id: `u${i}`, role: 'user', content: `q${i} ${'x'.repeat(chars)}` })
    msgs.push({ id: `a${i}`, role: 'assistant', content: `a${i} ${'x'.repeat(chars)}` })
  }
  shared.chatMessages.value = msgs
  return msgs
}

const summaryTurn = () => shared.chatMessages.value.find((m) => m.summary)

describe('useWidgetChat — compacting a long conversation', () => {
  it('replaces the older turns with one summary and keeps the recent ones verbatim', async () => {
    seedThread()
    const c = chat()
    const before = c.contextTokens.value

    expect(await c.compactContext()).toBe(true)

    const msgs = shared.chatMessages.value
    expect(h.compactions).toHaveLength(1)
    expect(msgs[0]!.summary?.droppedMessages).toBe(12)
    expect(msgs[0]!.content).toBe(h.summaryText)
    expect(msgs[0]!.role).toBe('user')
    expect(msgs.slice(1).map((m) => m.id)).toEqual(['u6', 'a6', 'u7', 'a7'])
    expect(msgs[0]!.summary!.tokensAfter).toBeLessThan(msgs[0]!.summary!.tokensBefore)
    expect(c.contextTokens.value).toBeLessThan(before)
  })

  it('hands the summariser the conversation, not the widget code', async () => {
    seedThread(3, 40)
    await chat().compactContext()
    const transcript = h.compactions[0]!
    expect(transcript).toContain('User: q0')
    expect(transcript).toContain('Builder: a0')
  })

  it('persists the fold as a REPLACE, so the dropped turns cannot come back', async () => {
    seedThread()
    await chat().compactContext()
    // A merging persist would leave the dropped per-message docs alive for the next
    // reconcile to re-adopt — the fold has to say it removed them.
    const lastCall = setWidgetChatMock.mock.calls[setWidgetChatMock.mock.calls.length - 1]!
    expect(lastCall[2]).toEqual({ replace: true })
  })

  it('sends the summary as tagged history, never as a fresh request', async () => {
    seedThread(3, 40)
    const c = chat()
    await c.compactContext()
    await c.send('and now?')

    const wire = JSON.stringify(h.lastApiMessages)
    expect(wire).toContain('<conversation_summary>')
    expect(wire).toContain(h.summaryText)
  })

  it('leaves the transcript alone when the summariser answers nothing', async () => {
    seedThread()
    h.summaryText = ''
    const before = shared.chatMessages.value.map((m) => m.id)

    expect(await quietly(() => chat().compactContext())).toBe(false)

    expect(shared.chatMessages.value.map((m) => m.id)).toEqual(before)
    expect(summaryTurn()).toBeUndefined()
  })

  it('refuses to fold a thread that has nothing to gain from it', async () => {
    shared.chatMessages.value = [
      { id: 'u0', role: 'user', content: 'make a chart' },
      { id: 'a0', role: 'assistant', content: 'done' }
    ]
    expect(await chat().compactContext()).toBe(false)
    expect(h.compactions).toHaveLength(0)
  })

  it('never folds while a build is running', async () => {
    seedThread()
    shared.generating.value = true
    expect(await chat().compactContext()).toBe(false)
    expect(h.compactions).toHaveLength(0)
  })
})

describe('useWidgetChat — compacting on its own at the ceiling', () => {
  it('folds before the next turn goes out, and still answers it', async () => {
    seedThread()
    const c = chat()
    expect(c.contextRatio.value).toBeGreaterThanOrEqual(0.95)

    await c.send('what did we decide about the timeframe?')

    expect(h.compactions).toHaveLength(1)
    const msgs = shared.chatMessages.value
    // The summary sits ABOVE the question that triggered it, not between the user and
    // the answer.
    expect(msgs[0]!.summary).toBeTruthy()
    expect(msgs[msgs.length - 1]!.role).toBe('assistant')
    expect(msgs[msgs.length - 1]!.pending).toBeFalsy()
    // And the request that went out is the SHORT one.
    expect(JSON.stringify(h.lastApiMessages)).toContain('<conversation_summary>')
  })

  it('leaves a thread with room to spare alone', async () => {
    seedThread(2, 200)
    const c = chat()
    expect(c.contextRatio.value).toBeLessThan(0.95)
    await c.send('carry on')
    expect(h.compactions).toHaveLength(0)
  })

  it('sends anyway when the fold fails — a failed compaction is not a lost turn', async () => {
    seedThread()
    h.summaryText = ''
    await quietly(() => chat().send('still need an answer'))
    const last = shared.chatMessages.value[shared.chatMessages.value.length - 1]!
    expect(last.role).toBe('assistant')
    expect(last.error).toBeFalsy()
  })

  it('treats Stop during the fold as cancelling the send', async () => {
    seedThread()
    h.compactAborts = true
    const c = chat()
    // The abort has to reach compactThread's own controller, which stop() aborts.
    const send = c.send('never mind')
    // Stop once the fold is genuinely in flight — before that there is no controller to
    // abort, exactly as in the app.
    await vi.waitFor(() => expect(h.compactions).toHaveLength(1))
    c.stop()
    expect(await send).toBeNull()
    // Nothing was appended: no bubble, no orphaned pending placeholder.
    expect(shared.chatMessages.value.some((m) => m.content === 'never mind')).toBe(false)
    expect(shared.chatMessages.value.some((m) => m.pending)).toBe(false)
  })
})

describe('useWidgetChat — what the context meter is measuring', () => {
  it('records the size of the request it actually sent', async () => {
    const c = chat()
    await c.send('build me a chart')
    const assistant = shared.chatMessages.value.find((m) => m.role === 'assistant')!
    // Measured from the assembled request, so it exists in both transports — platform
    // mode never reports round-one input on the wire.
    expect(assistant.promptTokens).toBeGreaterThan(0)
  })

  it('grows as the conversation does', async () => {
    const c = chat()
    await c.send('one')
    const after1 = c.contextTokens.value
    await c.send('two')
    expect(c.contextTokens.value).toBeGreaterThan(after1)
  })
})

// The first turn of a session reprocesses its whole prefix before the first token — 7.1 s
// cold against ~1 s warm, measured. The composer warms it while the user types; what
// matters is that it warms the block the turn really sends, and does not spend a cache
// write per keystroke.
describe('useWidgetChat.prewarm — warming the cache for the turn being typed', () => {
  it('warms the stable block the turn then sends, once per prefix', async () => {
    const c = chat()
    await c.prewarm('build a clock')
    await c.prewarm('build a clock widget') // same venues → same prefix → no second write
    expect(h.prewarms).toEqual([{ stable: 'STABLE CONTEXT', fast: false, deepThink: false, webSearch: false }])

    await c.send('build a clock widget')
    const lead = h.lastApiMessages[0] as { content: { text: string, cache_control?: unknown }[] }
    expect(lead.content[0]).toEqual({ type: 'text', text: 'STABLE CONTEXT', cache_control: { type: 'ephemeral' } })
  })

  it('warms again once the cache it wrote would have expired', async () => {
    const c = chat()
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      await c.prewarm('build a clock')
      now += 5 * 60_000
      await c.prewarm('build a clock')
    } finally {
      clock.mockRestore()
    }
    expect(h.prewarms).toHaveLength(2)
  })

  it('does not warm for a near-empty draft, or while a turn is running', async () => {
    const c = chat()
    await c.prewarm('hi')
    shared.generating.value = true
    await c.prewarm('build a clock')
    expect(h.prewarms).toEqual([])
  })
})


// ── The composer's queue, mode and the timeline the turn settles with ──
describe('queue, plan mode and the settled timeline', () => {
  it('forwards the plan flag and the @-mentioned files, defaulting plan to the composer mode', async () => {
    const c = chat()
    await c.send('build it', { mentionedFiles: ['lib/api.js'] })
    expect(h.chatCalls.at(-1)).toEqual({ plan: false, mentionedFiles: ['lib/api.js'] })
    c.setMode('plan')
    await c.send('plan it')
    expect(h.chatCalls.at(-1)?.plan).toBe(true)
    await c.send('explicit', { plan: false })
    expect(h.chatCalls.at(-1)?.plan).toBe(false)
  })

  it('puts the plan instruction and the mentioned files in the prompt itself, not only in the loop flags', async () => {
    // A BYOK turn never reaches the route, and the route only builds a turn for mobile:
    // the client's prompt is the only place the model can learn it is planning.
    const c = chat()
    await c.send('build it', { mentionedFiles: ['lib/api.js'] })
    c.setMode('plan')
    await c.send('plan it')
    expect(h.turnParts).toEqual([
      { plan: false, mentionedFiles: ['lib/api.js'] },
      { plan: true, mentionedFiles: undefined }
    ])
    expect(h.turnParts.map((x) => x.plan)).toEqual(h.chatCalls.map((x) => x.plan))
  })

  it('stores the timeline the AI layer settled, once, on the assistant turn', async () => {
    h.reply = { ...h.reply, events: [{ id: 'e1', type: 'text', text: 'built it', done: true }] } as never
    await chat().send('go')
    expect(assistant()?.events).toEqual([{ id: 'e1', type: 'text', text: 'built it', done: true }])
    // The thread was persisted at send (user turn) and at settle — never per token.
    expect(h.persisted.length).toBeLessThanOrEqual(2)
    expect(h.persisted.at(-1)?.find((m) => m.role === 'assistant')?.events).toHaveLength(1)
  })

  it('leaves events off a turn whose AI layer reported none (older transports)', async () => {
    await chat().send('go')
    expect(assistant()?.events).toBeUndefined()
  })

  it('drains ONE queued prompt after a turn settles, in order', async () => {
    const c = chat()
    c.enqueue({ text: 'second', plan: true })
    c.enqueue({ text: 'third' })
    await c.send('first')
    // The drain runs on a microtask after send()'s own finally.
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    const users = thread().filter((m) => m.role === 'user').map((m) => m.content)
    expect(users).toEqual(['first', 'second', 'third'])
    expect(h.chatCalls.map((x) => x.plan)).toEqual([false, true, false])
    expect(c.queue.value).toEqual([])
  })

  it('is busy from the moment a turn is sent: a second send while the first assembles is refused', async () => {
    let release!: () => void
    h.briefsGate = new Promise<void>((r) => { release = r })
    const c = chat()
    const first = c.send('first')
    await new Promise((r) => setTimeout(r, 0))
    // Still assembling: the AI layer has not started, yet the composer must read busy.
    expect(h.chatCalls).toHaveLength(0)
    expect(c.sending.value).toBe(true)
    expect(await c.send('second')).toBeNull()
    release()
    await first
    expect(h.chatCalls).toHaveLength(1)
    expect(thread().filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['first'])
    expect(c.sending.value).toBe(false)
  })

  it('Stop while the turn is still assembling sends nothing and retracts the turn', async () => {
    let release!: () => void
    h.briefsGate = new Promise<void>((r) => { release = r })
    const c = chat()
    const first = c.send('first')
    await new Promise((r) => setTimeout(r, 0))
    c.stop()
    release()
    expect(await first).toBeNull()
    expect(h.chatCalls).toHaveLength(0)
    expect(thread()).toEqual([])
    expect(c.sending.value).toBe(false)
  })

  it('Stop takes the queue first and hands it back, so nothing fires after an interrupt', async () => {
    const c = chat()
    c.enqueue({ text: 'later' })
    const returned = c.stop()
    expect(returned.map((q) => q.text)).toEqual(['later'])
    expect(c.queue.value).toEqual([])
  })

  it('shares queue and mode across instances of the same widget', () => {
    const a = useWidgetChat(() => WID)
    const b = useWidgetChat(() => WID)
    a.setMode('plan')
    a.enqueue({ text: 'x' })
    expect(b.mode.value).toBe('plan')
    expect(b.queue.value.map((q) => q.text)).toEqual(['x'])
    expect(useWidgetChat(() => 'other-widget').queue.value).toEqual([])
  })

  it('sums the thread’s spend for /cost and keeps local notes out of persistence', async () => {
    const c = chat()
    h.reply = { ...h.reply, usage: { inputTokens: 100, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 } } as never
    await c.send('one')
    await c.send('two')
    expect(c.cost.value).toMatchObject({ turns: 2, usage: { outputTokens: 80 } })
    c.note('cost', 'text')
    expect(c.notes.value).toHaveLength(1)
    expect(h.persisted.at(-1)?.some((m) => (m as { kind?: string }).kind)).toBe(false)
  })
})

// ── The queue drains itself ──
//
// THE BUG: the queue was only pulled from send()'s finally, and only if the builder was free
// at that exact moment. A turn that handed over to a background build (every long build
// does), or settled while the AI layer still read `generating`, left the queue stranded:
// the prompts sat under the composer and nothing ever sent them. Now every instance with a
// scope (the chat panel is one) watches what holds the builder and drains when it clears.
describe('the queue drains itself when the builder frees up', () => {
  /** An instance the way the chat panel has one: inside a scope, so it watches. */
  function mounted() {
    const scope = effectScope()
    const c = scope.run(() => useWidgetChat(() => WID))!
    return { c, stop: () => scope.stop() }
  }
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  }
  const users = () => thread().filter((m) => m.role === 'user').map((m) => m.content)

  it('sends the queued prompt once a background build finishes — it used to stall for good', async () => {
    const { c, stop } = mounted()
    h.throws = new BuildContinuesError('job-9')
    await c.send('a full trading terminal')
    h.throws = null
    c.enqueue({ text: 'then add a dark theme' })
    await settle()
    // The build goes on server-side: the queue waits for it.
    expect(users()).toEqual(['a full trading terminal'])
    expect(c.queue.value.map((q) => q.text)).toEqual(['then add a dark theme'])

    // The job finished (realtime clears the mirror): the queued prompt goes out by itself.
    useWidgetBuildState().value = {}
    await settle()
    expect(users()).toEqual(['a full trading terminal', 'then add a dark theme'])
    expect(c.queue.value).toEqual([])
    stop()
  })

  it('sends it when the AI layer stops reading busy, even after send() already returned', async () => {
    const { c, stop } = mounted()
    shared.generating.value = true
    c.enqueue({ text: 'next' })
    await settle()
    expect(h.chatCalls).toHaveLength(0)
    shared.generating.value = false
    await settle()
    expect(users()).toEqual(['next'])
    stop()
  })

  it('two watching instances send a queued prompt once, not twice', async () => {
    const a = mounted()
    const b = mounted()
    shared.generating.value = true
    a.c.enqueue({ text: 'only once' })
    shared.generating.value = false
    await settle()
    expect(users()).toEqual(['only once'])
    expect(h.chatCalls).toHaveLength(1)
    a.stop()
    b.stop()
  })

  it('in order: one prompt per turn, in the order they were typed', async () => {
    const { c, stop } = mounted()
    shared.generating.value = true
    c.enqueue({ text: 'one' })
    c.enqueue({ text: 'two' })
    shared.generating.value = false
    await settle()
    expect(users()).toEqual(['one', 'two'])
    expect(h.turnParts.map((p) => p.batch)).toEqual([undefined, undefined])
    stop()
  })

  it('in parallel: the whole queue goes out as ONE numbered turn, worked by a team', async () => {
    chatPrefs.ref!.value = { ...chatPrefs.ref!.value, queueMode: 'parallel' }
    const { c, stop } = mounted()
    shared.generating.value = true
    c.enqueue({ text: 'add a legend', mentionedFiles: ['lib/chart.js'] })
    c.enqueue({ text: 'dark theme' })
    c.enqueue({ text: 'export to CSV', mentionedFiles: ['lib/chart.js', 'lib/table.js'] })
    shared.generating.value = false
    await settle()
    expect(users()).toEqual(['1. add a legend\n\n2. dark theme\n\n3. export to CSV'])
    expect(h.turnParts.at(-1)).toMatchObject({ batch: 3, mentionedFiles: ['lib/chart.js', 'lib/table.js'] })
    // Parallel IS a team turn, whatever the Turbo button says.
    expect(h.teams).toEqual(['turbo'])
    expect(c.queue.value).toEqual([])
    stop()
  })

  it('waits while a queued prompt is open for editing, then sends the edited text', async () => {
    const { c, stop } = mounted()
    shared.generating.value = true
    const q = c.enqueue({ text: 'add a legnd' })
    c.beginEditQueued(q.id)
    shared.generating.value = false
    await settle()
    expect(h.chatCalls).toHaveLength(0)
    c.endEditQueued(q.id, 'add a legend')
    await settle()
    expect(users()).toEqual(['add a legend'])
    stop()
  })

  it('an edit emptied to nothing removes the prompt; a cancelled edit keeps it as it was', async () => {
    const c = chat()
    const a = c.enqueue({ text: 'keep me' })
    const b = c.enqueue({ text: 'drop me' })
    c.beginEditQueued(a.id)
    c.endEditQueued(a.id)
    c.beginEditQueued(b.id)
    c.endEditQueued(b.id, '   ')
    expect(c.queue.value.map((q) => q.text)).toEqual(['keep me'])
    expect(c.editingQueuedId.value).toBeNull()
  })

  it('pauses after a failed turn instead of running the queue into it; Resume carries on', async () => {
    const { c, stop } = mounted()
    c.enqueue({ text: 'then add a legend' })
    h.throws = new Error('upstream 500')
    await quietly(() => c.send('a BTC chart'))
    await settle()
    expect(users()).toEqual(['a BTC chart'])
    expect(c.queueHold.value).toMatchObject({ reason: 'failed' })
    expect(c.queue.value.map((q) => q.text)).toEqual(['then add a legend'])

    h.throws = null
    c.resumeQueue()
    await settle()
    expect(users()).toEqual(['a BTC chart', 'then add a legend'])
    expect(c.queueHold.value).toBeNull()
    stop()
  })

  // THE LIVE FAILURE: a server-side build landed a new widget's first code, the host flipped
  // the widget to its UI, the chat panel (the only watcher) unmounted, and the prompt queued
  // behind the build waited forever. The keeper drains it with no panel open at all.
  it('a queue keeper sends the prompt with no panel open, then retires once all is done', async () => {
    const app = { runWithContext: <T>(fn: () => T) => fn() }
    const c = chat() // no scope: nothing watches on its behalf
    h.throws = new BuildContinuesError('job-7')
    await c.send('a full trading terminal')
    h.throws = null
    c.enqueue({ text: 'then add a dark theme' })
    ensureQueueKeeper(WID, app)
    expect(hasQueueKeeper(WID)).toBe(true)
    await settle()
    expect(users()).toEqual(['a full trading terminal'])

    // The server build finished; no panel is mounted.
    useWidgetBuildState().value = {}
    await settle()
    expect(users()).toEqual(['a full trading terminal', 'then add a dark theme'])
    expect(c.queue.value).toEqual([])
    // Nothing left to send and the builder is idle: the keeper goes away.
    await settle()
    expect(hasQueueKeeper(WID)).toBe(false)
  })

  it('Stop clears a pause along with the queue', () => {
    const c = chat()
    c.enqueue({ text: 'x' })
    c.queueHold.value = { reason: 'failed', at: 1 }
    c.stop()
    expect(c.queueHold.value).toBeNull()
  })
})

// Turbo = a team. Off, ONE agent does the turn step by step; on, the builder may run up to
// 20 agents at once. The mode rides every request, so all three executors enforce it.
describe('the Turbo button picks how many agents a turn may run', () => {
  it('runs solo with Turbo off, as a team with it on, and an app-sent repair always solo', async () => {
    const c = chat()
    await c.send('a chart')
    chatPrefs.ref!.value = { ...chatPrefs.ref!.value, team: true }
    await c.send('a whole trading app')
    await c.send('fix the crash', { auto: true })
    expect(h.teams).toEqual(['solo', 'turbo', 'solo'])
  })
})

