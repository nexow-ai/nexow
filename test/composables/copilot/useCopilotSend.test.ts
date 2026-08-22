// useCopilot.send() — the guarantee that a turn ALWAYS settles into something the
// user can read, whatever goes wrong on the way there.
//
// The panel awaits send() from a submit handler with no catch, and a turn is bracketed
// by two locks: `runningIds` (which is what actually disables the composer) and the
// assistant bubble's `status: 'running'` (the spinner). Both are cleared by runSend's
// own `finally` — so any rejection that escapes BEFORE that try is a panel frozen
// behind a spinner, with an unhandled promise in the console and nothing on screen to
// say why. That is the reported break, pinned here at the composable level rather than
// inferred from a screenshot.
//
// The three windows that matter, in the order send() walks them:
//   1. PRE-FLIGHT — whenHydrated / ensurePlatformAiWhenSignedIn, which run BEFORE the
//      user's message is appended. A rejection here reaches the user as: tap send, the
//      text disappears from the composer, and nothing whatsoever happens.
//   2. SETUP — everything between painting the spinner and entering runSend's try.
//   3. THE RUN — already covered by typed error branches; asserted here to prove the
//      outer wrapper stays inert on a turn that settled by itself.
//
// The transport (runCopilotAgentLoop), the tool surface, persistence and the account
// composables are all mocked to the smallest thing that keeps send() honest; the Nuxt
// environment supplies the auto-imports and the real translator, so the strings the
// user would actually read are asserted against the shipped locale.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'

// Read through fs, NOT `import … from '…/copilot.json'`: the i18n plugin pre-compiles
// locale JSON to message ASTs at import time, so an imported "string" is an AST node
// and every comparison against what t() returns fails on shape.
const en = JSON.parse(
  readFileSync(`${process.cwd()}/i18n/locales/en/copilot.json`, 'utf8')
) as { copilot: Record<string, string> }

// Plain values only: vi.hoisted runs before any import, so nothing reactive here.
const h = vi.hoisted(() => ({
  /** Reject the two pre-flight awaits (window 1). */
  breakPreflight: false,
  /** HANG the pre-flight: never resolve, never reject. What a stalled
   *  `$fetch('/api/vault/list')` does to whenHydrated() — an await no catch can see. */
  hangPreflight: false,
  /** Throw SYNCHRONOUSLY from per-turn setup, after the spinner is painted (window 2).
   *  Sync on purpose: `ensureConnectionsLoaded().catch(…)` only catches a REJECTION —
   *  a synchronous throw happens before `.catch` is ever attached to anything. */
  breakSetup: false,
  /** Throw from the NARROWEST window: after the spinner is painted but before
   *  markRunning() — so `runningIds` never records the turn and the run registry
   *  alone cannot tell that anything is stuck. */
  breakBeforeLock: false,
  /** Throw from inside the run's own try (window 3). */
  breakRun: false,
  /** What the agent loop emits before returning; 'nothing' = a turn with no output. */
  emit: 'answer' as 'answer' | 'nothing',
  /** Platform (credit-gated) or private (BYOK) mode. */
  mode: 'private' as 'platform' | 'private',
  notices: [] as Array<Record<string, unknown>>,
  // ── compaction ──
  /** What the summariser turn "writes". Empty = a turn that answered nothing. */
  summaryText: 'Earlier: the user built a BTC board (w-17, w-18).',
  /** Every compaction call the loop received (maxRounds 1 is the summariser). */
  compactions: 0,
  /** Round-1 usage the transport reports for a normal turn — the context measurement. */
  turnUsage: null as null | Record<string, number>,
  /** Ran at the top of the summariser turn; the abort case calls stop() from here. */
  onCompactStart: null as null | (() => void),
  /** Last request the loop was handed, for asserting what compaction actually sends. */
  lastMessages: [] as Array<{ role: string, content: unknown }>
}))

vi.mock('~/composables/codegen/useApiKey', async () => {
  const { ref, computed } = await import('vue')
  return {
    createBrowserAnthropic: async () => ({}),
    useApiKey: () => ({
      apiKey: ref('sk-test'),
      hasKey: ref(true),
      mode: computed(() => h.mode),
      whenHydrated: async () => {
        if (h.hangPreflight) await new Promise(() => {})
        if (h.breakPreflight) throw new Error('key store never hydrated')
      }
    })
  }
})

vi.mock('~/composables/codegen/useAiProviderPrompt', () => ({
  ensurePlatformAiWhenSignedIn: async () => {
    if (h.breakPreflight) throw new Error('vault unreachable')
  },
  // Not used by send(), but the client plugin that runs at app init imports it.
  initAiProviderPrompt: () => {}
}))

vi.mock('~/copilot/copilotPlatformClient', () => ({ createPlatformAnthropic: () => ({}) }))

vi.mock('~/copilot/copilotAgentLoop', () => ({
  // Real LoopEvent kinds — the event sink switches on `kind`, and "the turn produced
  // nothing" is measured by how many events landed on the message.
  runCopilotAgentLoop: async (opts: {
    onEvent: (e: Record<string, unknown>) => void
    onUsage?: (u: Record<string, number>) => void
    messages: Array<{ role: string, content: unknown }>
    maxRounds?: number
    signal?: AbortSignal
  }) => {
    h.lastMessages = opts.messages
    // maxRounds 1 with no tools IS the summariser turn — see compactSession.
    if (opts.maxRounds === 1) {
      h.compactions++
      h.onCompactStart?.()
      if (opts.signal?.aborted) throw new Error('Copilot run aborted')
      if (!h.summaryText) return
      opts.onEvent({ kind: 'text-start', blockKey: 's0' })
      opts.onEvent({ kind: 'text-delta', blockKey: 's0', delta: h.summaryText })
      opts.onEvent({ kind: 'text-stop', blockKey: 's0' })
      return
    }
    if (h.breakRun) throw new Error('transport died')
    if (h.turnUsage) opts.onUsage?.(h.turnUsage)
    if (h.emit === 'nothing') return
    opts.onEvent({ kind: 'text-start', blockKey: 'b0' })
    opts.onEvent({ kind: 'text-delta', blockKey: 'b0', delta: 'here you go' })
    opts.onEvent({ kind: 'text-stop', blockKey: 'b0' })
  }
}))

vi.mock('~/copilot/copilotTools', () => ({
  COPILOT_SERVER_TOOLS: [],
  copilotClientTools: () => [],
  copilotToolKind: () => 'action',
  copilotToolTitle: () => 'tool',
  makeCopilotExecutor: () => async () => ({ ok: true })
}))

vi.mock('~/composables/copilot/useCopilotToolDeps', () => ({
  useCopilotToolDeps: () => ({
    // The one await sitting between markRunning() and the run's try. See `breakSetup`.
    ensureConnectionsLoaded: () => {
      if (h.breakSetup) throw new TypeError('connections module failed to load')
      return Promise.resolve()
    },
    connectionsSummary: () => '',
    widgetsSummary: () => '',
    buildDeps: () => ({})
  })
}))

// `prefs.value` is read once between painting the spinner and taking the run lock —
// which makes it the injection point for that window. The specific statement is not the
// point; any of them throwing has the same consequence.
vi.mock('~/composables/copilot/useCopilotPrefs', async () => {
  const { ref } = await import('vue')
  const real = ref({
    connectorsEnabled: true,
    widgetsEnabled: true,
    webSearch: false,
    tradingEnabled: false,
    reasoningLevel: 'balanced'
  })
  const prefs = {
    get value() {
      if (h.breakBeforeLock) throw new TypeError('prefs store is not readable')
      return real.value
    },
    set value(v) { real.value = v }
  }
  return { useCopilotPrefs: () => ({ prefs, setReasoning: () => {} }) }
})

vi.mock('~/copilot/copilotDb', () => ({
  listConversations: async () => [],
  getConversation: async () => null,
  saveConversation: async () => {},
  deleteConversation: async () => {}
}))

vi.mock('~/composables/account/useAuth', async () => {
  const { ref } = await import('vue')
  return { useAuth: () => ({ isAuthenticated: ref(true), user: ref({ id: 'u1' }) }) }
})

vi.mock('~/composables/account/useCredits', () => ({ useCredits: () => ({ refresh: vi.fn() }) }))
vi.mock('~/composables/account/useUsage', () => ({ recordUsage: vi.fn(async () => {}) }))
vi.mock('~/composables/widgets/useWidgetCapture', () => ({
  useWidgetCapture: () => ({ captureWidget: vi.fn(), captureGroup: vi.fn() })
}))
vi.mock('~/widgets/db', () => ({ getWidgetState: async () => null }))
vi.mock('~/sync/replicator', () => ({ registerCollectionApplier: vi.fn() }))
vi.mock('~/utils/notify', () => ({
  notify: (n: Record<string, unknown>) => { h.notices.push(n) },
  clearNotifyThrottle: () => {}
}))

import { useCopilot } from '~/composables/copilot/useCopilot'
import { ensureSession, markRunning, resetSessions, runningIds } from '~/copilot/copilotSessions'
import type { CopilotMessage } from '~/copilot/copilotTypes'

const INTERRUPTED = en.copilot.streamInterruptedInline

beforeEach(() => {
  resetSessions()
  runningIds.clear()
  h.breakPreflight = false
  h.hangPreflight = false
  h.breakSetup = false
  h.breakBeforeLock = false
  h.breakRun = false
  h.emit = 'answer'
  h.mode = 'private'
  h.notices = []
  h.summaryText = 'Earlier: the user built a BTC board (w-17, w-18).'
  h.compactions = 0
  h.turnUsage = null
  h.onCompactStart = null
  h.lastMessages = []
  // A fresh thread per case: activeId is persisted, so without this each test would
  // append to the previous one's transcript.
  useCopilot().newChat()
})

/** The active session's transcript. */
function transcript(): CopilotMessage[] {
  return useCopilot().messages.value
}
function assistant(): CopilotMessage | undefined {
  return transcript().find((m) => m.role === 'assistant')
}
/** Everything that would keep the panel locked or spinning. */
function frozen(): { composer: boolean, spinner: boolean, status: string } {
  const c = useCopilot()
  return {
    composer: c.isStreaming.value,
    spinner: assistant()?.status === 'running',
    status: c.status.value
  }
}
/** Silence the console for a case that is SUPPOSED to log, and restore after. */
async function quietly(run: () => Promise<unknown>): Promise<unknown> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try { return await run() } finally { warn.mockRestore(); err.mockRestore() }
}

describe('useCopilot.send — a turn that answers', () => {
  it('settles the bubble and releases both locks', async () => {
    await useCopilot().send('what is my P&L?')
    expect(assistant()?.status).toBe('done')
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'ready' })
  })

  it('does not re-settle a turn that already resolved on its own', async () => {
    // The outer wrapper must be INERT on the happy path. If its "stuck" test were
    // loose enough to fire here, it would paint an error over a good answer.
    await useCopilot().send('hello')
    expect((assistant()?.events ?? []).some((e) => e.type === 'error')).toBe(false)
    expect(h.notices).toEqual([])
  })
})

describe('useCopilot.send — a turn that dies in pre-flight', () => {
  it('still sends when the key store and the vault are both unreachable', async () => {
    // Before this, the user got: text gone from the composer, no bubble, no spinner,
    // no error. Whatever these two would have refreshed is already in memory from
    // boot, so the turn goes out on that rather than not going out at all.
    h.breakPreflight = true
    await expect(quietly(() => useCopilot().send('still works?'))).resolves.toBe(true)

    expect(transcript().filter((m) => m.role === 'user')).toHaveLength(1)
    expect(assistant()?.status).toBe('done')
    expect(frozen().composer).toBe(false)
  })
})

describe('useCopilot.send — a turn that dies during setup', () => {
  // Window 2: past the spinner, short of the run's own try. Nothing in that stretch
  // used to settle anything at all.
  it('never leaves the composer locked behind a spinner', async () => {
    h.breakSetup = true
    await expect(quietly(() => useCopilot().send('build me a chart'))).resolves.toBe(true)
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'error' })
  })

  it('says so in the transcript, not only in the console', async () => {
    h.breakSetup = true
    await quietly(() => useCopilot().send('build me a chart'))

    expect((assistant()?.events ?? []).at(-1)).toMatchObject({ type: 'error', message: INTERRUPTED })
    expect(h.notices.at(-1)).toMatchObject({ level: 'error', title: en.copilot.sendError })
  })

  it('keeps the user message, so the thread still shows what was asked', async () => {
    h.breakSetup = true
    await quietly(() => useCopilot().send('build me a chart'))
    expect(transcript().filter((m) => m.role === 'user')).toHaveLength(1)
  })

  it('settles a throw that lands BEFORE the run lock is taken', async () => {
    // The narrow window between painting the spinner and markRunning(). `runningIds`
    // is empty here, so a rescue keyed only on the run registry sees nothing wrong
    // while the bubble spins forever — and the turn has to be bound to its message
    // from the line the message is created, not from the line the lock is taken.
    // Captured BEFORE arming, and disarmed immediately after: useCopilot() itself reads
    // prefs to register a watch, so an armed composable would blow up on construction
    // rather than inside the turn — which is not the window under test.
    const c = useCopilot()
    h.breakBeforeLock = true
    await expect(quietly(() => c.send('too early'))).resolves.toBe(true)
    h.breakBeforeLock = false

    expect(runningIds.size).toBe(0)
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'error' })
    expect((assistant()?.events ?? []).at(-1)).toMatchObject({ type: 'error', message: INTERRUPTED })
  })

  it('settles the thread the turn was BOUND to, not whatever is on screen later', async () => {
    // A run captures its session up front so it keeps streaming into its own
    // transcript when the user opens another thread mid-run. Re-reading
    // activeSession() in the wrapper would therefore mark the WRONG conversation
    // failed — and leave the real one locked forever.
    const c = useCopilot()
    h.breakSetup = true
    await quietly(async () => {
      const inFlight = c.send('on thread A')
      c.newChat() // the user switches away while it is failing
      await inFlight
    })

    // The new thread is untouched and typable…
    expect(transcript()).toEqual([])
    expect(frozen().composer).toBe(false)
    // …and nothing anywhere in the registry is still holding a lock.
    expect(runningIds.size).toBe(0)
  })
})

describe('useCopilot.send — a turn that produces nothing', () => {
  it('marks an empty loop as interrupted, not as a blank successful answer', async () => {
    // A stream that dies before the first token used to close cleanly, painting an
    // empty COPILOT block with a duration under it and no way to retry.
    h.emit = 'nothing'
    await useCopilot().send('anything')
    expect(assistant()?.status).toBe('error')
    expect((assistant()?.events ?? []).at(-1)).toMatchObject({ type: 'error', message: INTERRUPTED })
  })

  it('releases the locks for a run that throws inside its own try', async () => {
    h.breakRun = true
    await useCopilot().send('anything')
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'error' })
  })
})

describe('useCopilot.send — totality', () => {
  it('is TOTAL: no combination of broken collaborators makes send() reject', async () => {
    h.breakPreflight = true
    h.breakSetup = true
    h.breakRun = true
    h.mode = 'platform'
    await expect(quietly(() => useCopilot().send('everything is broken'))).resolves.toBe(true)

    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'error' })
    expect(runningIds.size).toBe(0)
  })

  it('stays sendable afterwards — a failed turn does not poison the thread', async () => {
    const c = useCopilot()
    h.breakSetup = true
    await quietly(() => c.send('first'))

    h.breakSetup = false
    await c.send('second')
    const assistants = transcript().filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(2)
    expect(assistants.at(-1)?.status).toBe('done')
    expect(frozen().composer).toBe(false)
  })
})

describe('useCopilot.send — a pre-flight that never answers', () => {
  it('goes out on the settings already in memory rather than waiting forever', async () => {
    // Window 1 again, but a HANG rather than a rejection — which the catch there cannot
    // see. In cloud mode the key lives in the account vault, so whenHydrated() resolves
    // off `$fetch('/api/vault/list')`, and that fetch has no timeout of its own: a
    // request that stalls instead of failing leaves the promise pending for good, on the
    // line directly above the one that appends the user's bubble.
    //
    // And it is LATCHED — whenHydrated() hands every later caller that same dead promise
    // — so the cost is not one lost message. It is every message for the rest of the
    // session dissolving out of the composer into nothing, until the user reloads. This
    // is the reported break ("I send a message, it vanishes, nothing happens").
    h.hangPreflight = true
    vi.useFakeTimers()
    let inFlight: Promise<unknown>
    try {
      inFlight = useCopilot().send('does this ever land?')
      await vi.advanceTimersByTimeAsync(30_000)
    } finally {
      vi.useRealTimers()
    }

    await expect(inFlight!).resolves.toBe(true)
    expect(transcript().filter((m) => m.role === 'user')).toHaveLength(1)
    expect(assistant()?.status).toBe('done')
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'ready' })
  })
})

describe('useCopilot.send — a thread that is already answering', () => {
  it('refuses the message instead of swallowing it, and says why', async () => {
    const c = useCopilot()
    const id = c.activeId.value!
    // A turn genuinely in flight. The composer plays its vanish and clears itself BEFORE
    // send() is called, so this return value is the only thing between a refusal and a
    // message the user watched dissolve into nothing — no bubble, no error, no way to
    // tell whether it was sent.
    ensureSession(id).controller = new AbortController()
    markRunning(id)

    await expect(c.send('and another thing')).resolves.toBe(false)
    expect(transcript()).toEqual([])
    expect(h.notices.at(-1)).toMatchObject({ level: 'info', title: en.copilot.busyTitle })
  })

  it('sends anyway when the lock has no run behind it', async () => {
    // A LEAKED lock. runSend assigns session.controller before markRunning and clears it
    // after markStopped, with no await inside either pair — so "locked, no controller"
    // cannot be a live turn, and is safe to release. Left alone it is a Copilot that
    // refuses every message for the rest of the session with nothing to explain it.
    const c = useCopilot()
    markRunning(c.activeId.value!)

    await expect(quietly(() => c.send('unstick yourself'))).resolves.toBe(true)
    expect(assistant()?.status).toBe('done')
    expect(runningIds.size).toBe(0)
    // Released, not reported as a failure: the user asked a question, not for a bug report.
    expect(h.notices).toEqual([])
  })
})

// ── Compaction ─────────────────────────────────────────────────────────────────
//
// Every send re-transmits the whole transcript, so a long thread pays for its own
// history on each question and eventually stops fitting at all. Compaction folds the
// older turns into one model-written summary. What matters here is that it replaces the
// right span, that the summary reaches the model as history rather than as something
// the user said, and that the 95% trigger fires by itself without eating the send.

/** ~90k chars per turn: eight of these estimate past the 200k-token budget. */
function bigThread(session: { messages: { value: CopilotMessage[] } }, turns = 8, chars = 90_000) {
  const msgs: CopilotMessage[] = []
  for (let i = 0; i < turns; i++) {
    msgs.push({ id: `u${i}`, role: 'user', parts: [{ type: 'text', text: `q${i} ${'x'.repeat(chars)}` }] })
    msgs.push({
      id: `a${i}`, role: 'assistant', status: 'done',
      events: [{ id: `e${i}`, type: 'text', text: `a${i} ${'x'.repeat(chars)}`, done: true }]
    })
  }
  session.messages.value = msgs
  return msgs
}

/** The active session, seeded with a thread long enough to be worth folding. The tick
 *  lets the badge's watcher catch up — the compaction decision itself does not wait on
 *  it (see sessionContextRatio), but the assertions here read the displayed figure. */
async function seedLongThread(turns = 8, chars = 90_000) {
  const c = useCopilot()
  const session = ensureSession(c.activeId.value!)
  bigThread(session, turns, chars)
  await nextTick()
  return { c, session }
}

describe('useCopilot — compacting a long conversation', () => {
  it('replaces the older turns with one summary and keeps the recent ones verbatim', async () => {
    const { c } = await seedLongThread()
    const before = c.contextTokens.value

    expect(await c.compactContext()).toBe(true)

    const msgs = transcript()
    expect(h.compactions).toBe(1)
    expect(msgs[0]!.summary?.text).toBe(h.summaryText)
    expect(msgs[0]!.role).toBe('user')
    // The tail the user can still see, unchanged and in order.
    expect(msgs.slice(1).map((m) => m.id)).toEqual(['u6', 'a6', 'u7', 'a7'])
    expect(msgs[0]!.summary?.droppedMessages).toBe(12)
    expect(msgs[0]!.summary?.tokensBefore).toBe(before)
    expect(msgs[0]!.summary?.tokensAfter).toBeLessThan(before)
    // The badge has to move, or nothing told the user it worked.
    expect(c.contextTokens.value).toBeLessThan(before)
  })

  it('sends the summary to the model as history, not as a user message', async () => {
    const { c } = await seedLongThread()
    await c.compactContext()
    await c.send('and now?')

    const [first] = h.lastMessages
    expect(first!.role).toBe('user')
    expect(JSON.stringify(first!.content)).toContain('<conversation_summary>')
    expect(JSON.stringify(first!.content)).toContain(h.summaryText)
    // Only the fold plus the four kept turns plus this question — not the original 16.
    expect(h.lastMessages.length).toBeLessThan(8)
  })

  it('leaves the transcript alone when the summariser answers nothing', async () => {
    const { c } = await seedLongThread()
    h.summaryText = ''
    const before = transcript().map((m) => m.id)

    expect(await quietly(() => c.compactContext())).toBe(false)

    expect(transcript().map((m) => m.id)).toEqual(before)
    expect(h.notices.some((n) => n.level === 'error')).toBe(true)
  })

  it('refuses to fold a thread that has nothing to gain from it', async () => {
    const c = useCopilot()
    await c.send('just the one question')
    expect(await c.compactContext()).toBe(false)
    expect(h.compactions).toBe(0)
  })

  it('releases the run lock either way, so the composer never stays stuck', async () => {
    const { c } = await seedLongThread()
    await c.compactContext()
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'ready' })

    h.summaryText = ''
    await quietly(() => c.compactContext())
    expect(frozen().composer).toBe(false)
  })
})

describe('useCopilot — compacting on its own at the ceiling', () => {
  it('folds the thread before the next turn goes out, and still answers it', async () => {
    const { c } = await seedLongThread()
    expect(c.contextRatio.value).toBeGreaterThanOrEqual(0.95)

    expect(await c.send('what did we conclude?')).toBe(true)

    expect(h.compactions).toBe(1)
    const msgs = transcript()
    // The summary sits ABOVE the question that triggered it, not between the user and
    // the answer.
    expect(msgs[0]!.summary).toBeTruthy()
    expect(msgs[msgs.length - 1]!.role).toBe('assistant')
    expect(msgs[msgs.length - 1]!.status).toBe('done')
    expect(msgs[msgs.length - 1]!.summary).toBeUndefined()
  })

  it('leaves a thread with room to spare alone', async () => {
    const { c } = await seedLongThread(2, 1000)
    expect(c.contextRatio.value).toBeLessThan(0.95)
    await c.send('carry on')
    expect(h.compactions).toBe(0)
  })

  it('sends anyway when the fold fails — a failed compaction is not a lost turn', async () => {
    const { c } = await seedLongThread()
    h.summaryText = ''
    expect(await quietly(() => c.send('still need an answer'))).toBe(true)
    expect(assistant()?.status).toBe('done')
  })

  it('treats Stop during the fold as cancelling the send, and hands the text back', async () => {
    const { c } = await seedLongThread()
    // Stop pressed while the summariser is running: there is no bubble yet, so carrying
    // on would run the very turn the user just cancelled.
    h.onCompactStart = () => c.stop()

    expect(await c.send('never mind')).toBe(false)

    expect(transcript().some((m) => m.parts?.some((p) => p.type === 'text' && p.text === 'never mind'))).toBe(false)
    expect(frozen()).toEqual({ composer: false, spinner: false, status: 'ready' })
  })
})

describe('useCopilot — what the context badge is measuring', () => {
  it('takes the real prompt size from the turn\'s first round, not the running spend', async () => {
    const c = useCopilot()
    h.turnUsage = { inputTokens: 40_000, outputTokens: 500, cacheReadTokens: 8_000, cacheWriteTokens: 2_000 }

    await c.send('measure me')

    // 40k + 8k + 2k of PROMPT — the 500 output tokens are spend, not context.
    expect(c.contextTokens.value).toBeGreaterThanOrEqual(50_000)
    expect(c.contextTokens.value).toBeLessThan(51_000)
  })

  it('grows as the conversation does', async () => {
    const c = useCopilot()
    await c.send('one')
    const after1 = c.contextTokens.value
    await c.send('two')
    expect(c.contextTokens.value).toBeGreaterThan(after1)
  })
})
