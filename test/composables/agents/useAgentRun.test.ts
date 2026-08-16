// The Test tab's live agent chat. The tool loop itself has its own suites; what
// this composable owns is everything AROUND it — turning the loop's event stream
// into a timeline, deciding what history the model is fed (never a failed turn's
// "Run failed…" text), and the failure taxonomy: out of credits, signed out, a
// missing BYOK key and a user-pressed Stop each end differently, and only the last
// one must keep whatever already streamed instead of painting an error over it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, defineComponent } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAgentRun, agentRunToolsConfig } from '~/composables/agents/useAgentRun'
import { makeAgent, type Agent } from '~/agents/contract'
import { InsufficientCreditsError, AuthRequiredError } from '~/codegen/credits'
import type { LoopEvent } from '~/copilot/copilotAgentLoop'
import type { TokenUsage } from '~/codegen/usage'

interface LoopOpts {
  model: string
  messages: Array<{ role: string, content: string }>
  onEvent: (e: LoopEvent) => void
  onUsage: (u: TokenUsage) => void
  signal: AbortSignal
}

const { runLoop, recordUsage, isCloudMode, createBrowserAnthropic, createPlatformAnthropic } = vi.hoisted(() => ({
  runLoop: vi.fn(),
  recordUsage: vi.fn(async () => {}),
  isCloudMode: vi.fn(() => true),
  createBrowserAnthropic: vi.fn(async () => ({ browser: true })),
  createPlatformAnthropic: vi.fn(() => ({ platform: true }))
}))

// The loop is the seam: a case drives `onEvent`/`onUsage` or throws, and asserts
// what this composable did with it.
vi.mock('~/copilot/copilotAgentLoop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/copilot/copilotAgentLoop')>()),
  runCopilotAgentLoop: runLoop
}))
vi.mock('~/copilot/copilotPlatformClient', () => ({ createPlatformAnthropic }))
vi.mock('~/composables/account/useUsage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/account/useUsage')>()),
  recordUsage
}))
vi.mock('~/sync/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/mode')>()),
  isCloudMode
}))
// These four are DIRECT imports in the composable, not auto-imports, so
// mockNuxtImport would never see them — they have to be mocked at the module.
vi.mock('~/composables/codegen/useApiKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/codegen/useApiKey')>()),
  createBrowserAnthropic,
  useApiKey: () => apiKeyState
}))
vi.mock('~/composables/account/useCredits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/account/useCredits')>()),
  useCredits: () => credits
}))
vi.mock('~/composables/agents/useAgentMemory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/agents/useAgentMemory')>()),
  useAgentMemory: () => memory
}))
vi.mock('~/composables/copilot/useCopilotToolDeps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/copilot/useCopilotToolDeps')>()),
  useCopilotToolDeps: () => toolDeps
}))

const apiKeyState = {
  mode: ref<'private' | 'platform'>('private'),
  apiKey: ref<string | null>('sk-test'),
  hasKey: ref(true),
  whenHydrated: vi.fn(async () => {})
}
const credits = { refresh: vi.fn() }
const memory = {
  readMemory: vi.fn(async () => 'remembered'),
  writeMemory: vi.fn(async () => {})
}
const toolDeps = {
  ensureConnectionsLoaded: vi.fn(async () => {}),
  buildDeps: vi.fn(() => ({}))
}

const inserted: Array<{ table: string, row: Record<string, unknown> }> = []
let insertError: { message: string } | null = null

const inertChannel = { on: () => inertChannel, subscribe: () => inertChannel }
const client = {
  from: vi.fn((table: string) => ({
    insert: (row: Record<string, unknown>) => {
      inserted.push({ table, row })
      return Promise.resolve({ error: insertError })
    },
    select: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) })
  })),
  channel: vi.fn(() => inertChannel),
  removeChannel: vi.fn()
}

const auth = { userId: ref<string | null>('u1'), isAuthenticated: ref(true) }
const busBroadcast = vi.fn()
const inboxAdd = vi.fn()

mockNuxtImport('useApiKey', () => () => apiKeyState)
mockNuxtImport('useCredits', () => () => credits)
mockNuxtImport('useAgentMemory', () => () => memory)
mockNuxtImport('useCopilotToolDeps', () => () => toolDeps)
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useWidgetBus', () => () => ({ broadcast: busBroadcast }))
mockNuxtImport('useBotInbox', () => () => ({ add: inboxAdd }))

type Run = ReturnType<typeof useAgentRun>

/** One mounted host for the file — useI18n needs a component instance. */
let api: Run | null = null
async function run(): Promise<Run> {
  if (api) return api
  const Host = defineComponent({
    setup() {
      api = useAgentRun()
      return () => null
    }
  })
  await mountSuspended(Host)
  return api!
}

function agent(mut: (a: Agent) => void = () => {}): Agent {
  const a = makeAgent('a1', 'Aurora', 0, 0)
  mut(a)
  return a
}

/** A complete TokenUsage — addUsage sums every field, so a partial one is NaN. */
function usage(inputTokens: number, outputTokens: number): TokenUsage {
  return { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

/** The options the composable handed the loop on its most recent call. */
const lastOpts = (): LoopOpts => runLoop.mock.calls.at(-1)![0] as LoopOpts

describe('agentRunToolsConfig', () => {
  // The harness switch has to stay meaningful: with Tools off, an agent runs
  // tool-less even if its saved grants say otherwise.
  it('revokes every grant when the Tools harness is off', () => {
    const cfg = agentRunToolsConfig(agent((a) => {
      a.spec.harness.tools = { enabled: false, grants: { web: true, market: true } } as never
    }))
    expect(Object.values(cfg.grants).some(Boolean)).toBe(false)
  })

  it('normalizes the saved grants when the harness is on', () => {
    const cfg = agentRunToolsConfig(agent((a) => {
      a.spec.harness.tools = { enabled: true, grants: { web: true } } as never
    }))
    expect(cfg.grants).toMatchObject({ web: true })
  })
})

describe('useAgentRun', () => {
  beforeEach(async () => {
    const r = await run()
    r.reset('a1')
    apiKeyState.mode.value = 'private'
    apiKeyState.hasKey.value = true
    apiKeyState.apiKey.value = 'sk-test'
    auth.userId.value = 'u1'
    inserted.length = 0
    insertError = null
    isCloudMode.mockReturnValue(true)
    vi.clearAllMocks()
    runLoop.mockImplementation(async (opts: LoopOpts) => {
      opts.onEvent({ kind: 'text-start', blockKey: 'b1' } as LoopEvent)
      opts.onEvent({ kind: 'text-delta', blockKey: 'b1', delta: 'Hello' } as LoopEvent)
    })
  })

  describe('a turn', () => {
    it('streams the reply and returns to idle', async () => {
      const r = await run()
      await r.send(agent(), 'hi there')

      const msgs = r.messagesFor('a1')
      expect(msgs.map(m => m.role)).toEqual(['user', 'assistant'])
      expect(msgs[0]!.content).toBe('hi there')
      expect(msgs[1]!.content).toBe('Hello')
      expect(r.statusFor('a1')).toBe('idle')
    })

    it('trims the prompt and ignores an empty one', async () => {
      const r = await run()
      await r.send(agent(), '   ')
      expect(runLoop).not.toHaveBeenCalled()
      expect(r.messagesFor('a1')).toEqual([])

      await r.send(agent(), '  spaced  ')
      expect(r.messagesFor('a1')[0]!.content).toBe('spaced')
    })

    it('refuses a second turn while one is streaming', async () => {
      const r = await run()
      let release: () => void = () => {}
      runLoop.mockImplementation(() => new Promise<void>((res) => { release = res }))

      const first = r.send(agent(), 'one')
      // send() awaits the key store before it reaches the loop.
      await new Promise(res => setTimeout(res, 0))
      await r.send(agent(), 'two')
      expect(runLoop).toHaveBeenCalledTimes(1)

      release()
      await first
    })

    it('keeps a separate transcript per agent', async () => {
      const r = await run()
      await r.send(agent(), 'to a1')
      await r.send(agent((a) => { a.id = 'a2' }), 'to a2')

      expect(r.messagesFor('a1')[0]!.content).toBe('to a1')
      expect(r.messagesFor('a2')[0]!.content).toBe('to a2')
      r.reset('a2')
    })

    // Feeding "Run failed…" back would have the model apologise for an error it
    // never made.
    it('sends prior turns as history but never a failed one', async () => {
      const r = await run()
      await r.send(agent(), 'first')

      runLoop.mockImplementationOnce(async () => { throw new Error('boom') })
      await r.send(agent(), 'doomed')

      await r.send(agent(), 'third')

      const sent = lastOpts().messages
      // The prompt that failed is still context; the "Run failed…" reply is not.
      expect(sent.map(m => m.content)).toEqual(['first', 'Hello', 'doomed', 'third'])
      expect(sent.some(m => m.content.includes('boom'))).toBe(false)
    })

    it('reset wipes the transcript and the status', async () => {
      const r = await run()
      await r.send(agent(), 'hi')
      r.reset('a1')

      expect(r.messagesFor('a1')).toEqual([])
      expect(r.statusFor('a1')).toBe('idle')
    })

    it('reports idle for an agent that has never run', async () => {
      const r = await run()
      expect(r.statusFor('never')).toBe('idle')
      expect(r.messagesFor('never')).toEqual([])
    })
  })

  describe('client selection', () => {
    it('goes browser-direct with the user’s key in private mode', async () => {
      const r = await run()
      await r.send(agent(), 'hi')

      expect(createBrowserAnthropic).toHaveBeenCalledWith('sk-test')
      expect(createPlatformAnthropic).not.toHaveBeenCalled()
      expect(credits.refresh).not.toHaveBeenCalled()
    })

    // Platform mode settles credits server-side per round, so the balance shown
    // in the header has to resync when the turn lands.
    it('goes through the credit-gated proxy in platform mode, then resyncs credits', async () => {
      apiKeyState.mode.value = 'platform'
      const r = await run()
      await r.send(agent(), 'hi')

      expect(createPlatformAnthropic).toHaveBeenCalledWith('/api/agents/stream')
      expect(createBrowserAnthropic).not.toHaveBeenCalled()
      expect(credits.refresh).toHaveBeenCalled()
    })

    // Private mode with no key can't call anything — say so in the chat rather
    // than failing silently.
    it('answers inline when private mode has no key', async () => {
      apiKeyState.hasKey.value = false
      const r = await run()

      await r.send(agent(), 'hi')

      const msgs = r.messagesFor('a1')
      expect(msgs).toHaveLength(2)
      expect(msgs[1]!.error).toBe(true)
      expect(msgs[1]!.content).toBeTruthy()
      expect(r.statusFor('a1')).toBe('error')
      expect(runLoop).not.toHaveBeenCalled()
    })

    it('waits for the key store to hydrate before deciding', async () => {
      const r = await run()
      await r.send(agent(), 'hi')
      expect(apiKeyState.whenHydrated).toHaveBeenCalled()
    })

    // …but WAITING is not the same as REQUIRING. whenHydrated reads storage, and it
    // runs before the user's message is appended: a rejection there meant they tapped
    // send and nothing whatsoever happened — no bubble, no error, no spinner.
    it('still sends when the key store fails to hydrate', async () => {
      apiKeyState.whenHydrated.mockRejectedValueOnce(new Error('IndexedDB unavailable'))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const r = await run()

      await expect(r.send(agent(), 'hi')).resolves.toBeUndefined()
      warn.mockRestore()

      expect(runLoop).toHaveBeenCalled()
      expect(r.messagesFor('a1')).toHaveLength(2)
    })

    // The composer is gated on this status, so 'streaming' is a lock. The ~90 lines of
    // per-turn setup between flipping it and the run's own try had no handler at all:
    // anything that threw there left the agent locked forever behind an empty bubble.
    it('never leaves a turn locked in streaming, whatever escapes', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      // A spec the setup cannot digest — stands in for any throw in that window.
      const broken = agent()
      Object.defineProperty(broken, 'spec', {
        get() { throw new TypeError('unreadable spec') }
      })
      const r = await run()

      await expect(r.send(broken, 'hi')).resolves.toBeUndefined()
      warn.mockRestore()
      err.mockRestore()

      expect(r.statusFor('a1')).toBe('error')
      const msgs = r.messagesFor('a1')
      expect(msgs.at(-1)).toMatchObject({ role: 'assistant', error: true })
      expect(msgs.at(-1)!.content).toBeTruthy()
    })
  })

  describe('timeline', () => {
    it('records a tool call from start to result', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'tool-start', toolUseId: 't1', name: 'get_quote' } as LoopEvent)
        opts.onEvent({ kind: 'tool-run', toolUseId: 't1', name: 'get_quote', input: { symbol: 'BTC' } } as LoopEvent)
        opts.onEvent({ kind: 'tool-result', toolUseId: 't1', name: 'get_quote', result: { isError: false, content: '42' } } as LoopEvent)
      })
      const r = await run()

      await r.send(agent(), 'price?')

      const events = r.messagesFor('a1')[1]!.events!
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ type: 'tool', name: 'get_quote', status: 'done', input: { symbol: 'BTC' }, result: '42' })
    })

    // A tool_use block that only materialized in the final message never emitted
    // a start — it still ran, so it still belongs on the timeline.
    it('creates the entry when only a result arrives', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'tool-result', toolUseId: 't9', name: 'late', result: { isError: true, content: 'nope' } } as LoopEvent)
      })
      const r = await run()

      await r.send(agent(), 'go')

      expect(r.messagesFor('a1')[1]!.events![0]).toMatchObject({ type: 'tool', name: 'late', status: 'error', result: 'nope' })
    })

    it('caps a huge tool result', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'tool-result', toolUseId: 't1', name: 'big', result: { isError: false, content: 'x'.repeat(5000) } } as LoopEvent)
      })
      const r = await run()

      await r.send(agent(), 'go')

      const ev = r.messagesFor('a1')[1]!.events![0] as { result: string }
      expect(ev.result).toHaveLength(1000)
    })

    it('records a web search and its results', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'search-start', toolUseId: 's1', query: 'btc' } as LoopEvent)
        opts.onEvent({ kind: 'search-result', toolUseId: 's1', query: 'btc', results: [{ title: 'a', url: 'u' }] } as LoopEvent)
      })
      const r = await run()

      await r.send(agent(), 'search')

      expect(r.messagesFor('a1')[1]!.events![0]).toMatchObject({ type: 'search', status: 'done', query: 'btc' })
    })

    it('marks a failed search', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'search-result', toolUseId: 's1', query: 'btc', results: [], error: 'upstream refused' } as LoopEvent)
      })
      const r = await run()

      await r.send(agent(), 'search')

      expect(r.messagesFor('a1')[1]!.events![0]).toMatchObject({ type: 'search', status: 'error' })
    })

    it('concatenates text deltas across blocks into the message body', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'text-start', blockKey: 'b1' } as LoopEvent)
        opts.onEvent({ kind: 'text-delta', blockKey: 'b1', delta: 'one ' } as LoopEvent)
        opts.onEvent({ kind: 'text-start', blockKey: 'b2' } as LoopEvent)
        opts.onEvent({ kind: 'text-delta', blockKey: 'b2', delta: 'two' } as LoopEvent)
      })
      const r = await run()

      await r.send(agent(), 'go')

      expect(r.messagesFor('a1')[1]!.content).toBe('one two')
      expect(r.messagesFor('a1')[1]!.events).toHaveLength(2)
    })

    // A turn that produced nothing must not render as a blank bubble.
    it('fills in a placeholder when the model said nothing', async () => {
      runLoop.mockImplementation(async () => {})
      const r = await run()

      await r.send(agent(), 'go')

      expect(r.messagesFor('a1')[1]!.content).toBeTruthy()
      expect(r.statusFor('a1')).toBe('idle')
    })

    it('marks a bare refusal as an error, but keeps partial text as a normal reply', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'refusal' } as LoopEvent)
      })
      const r = await run()
      await r.send(agent(), 'go')
      expect(r.messagesFor('a1')[1]!.error).toBe(true)

      r.reset('a1')
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'text-start', blockKey: 'b1' } as LoopEvent)
        opts.onEvent({ kind: 'text-delta', blockKey: 'b1', delta: 'partial' } as LoopEvent)
        opts.onEvent({ kind: 'refusal' } as LoopEvent)
      })
      await r.send(agent(), 'go')
      expect(r.messagesFor('a1')[1]).toMatchObject({ content: 'partial', error: false })
    })
  })

  describe('failures', () => {
    it('paints the message and flips to error on a generic failure', async () => {
      runLoop.mockImplementation(async () => { throw new Error('upstream 500') })
      const r = await run()

      await r.send(agent(), 'go')

      expect(r.messagesFor('a1')[1]!.error).toBe(true)
      expect(r.messagesFor('a1')[1]!.content).toContain('upstream 500')
      expect(r.statusFor('a1')).toBe('error')
    })

    it.each([
      ['out of credits', () => new InsufficientCreditsError(0)],
      ['signed out', () => new AuthRequiredError()]
    ])('has its own inline answer when %s', async (_label, make) => {
      runLoop.mockImplementation(async () => { throw make() })
      const r = await run()

      await r.send(agent(), 'go')

      const msg = r.messagesFor('a1')[1]!
      expect(msg.error).toBe(true)
      // Not the generic "Run failed: <msg>" text — these have a fix to point at.
      expect(msg.content).not.toContain('insufficient_credits')
      expect(msg.content).not.toContain('auth_required')
      expect(r.statusFor('a1')).toBe('error')
    })

    // Stop is not a failure: keep whatever streamed and go quietly idle.
    it('keeps the partial reply when the user stops the run', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'text-start', blockKey: 'b1' } as LoopEvent)
        opts.onEvent({ kind: 'text-delta', blockKey: 'b1', delta: 'half a th' } as LoopEvent)
        ;(await run()).stop('a1')
        throw new Error('aborted')
      })
      const r = await run()

      await r.send(agent(), 'go')

      expect(r.messagesFor('a1')[1]!.content).toBe('half a th')
      expect(r.messagesFor('a1')[1]!.error).toBeFalsy()
      expect(r.statusFor('a1')).toBe('idle')
    })

    it('says so when a stop landed before any text', async () => {
      runLoop.mockImplementation(async () => {
        ;(await run()).stop('a1')
        throw new Error('aborted')
      })
      const r = await run()

      await r.send(agent(), 'go')

      expect(r.messagesFor('a1')[1]!.content).toBeTruthy()
      expect(r.statusFor('a1')).toBe('idle')
    })

    // Tokens were spent before the failure; not accounting them is free usage.
    it('still records the tokens a failed turn burned', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onUsage(usage(100, 20))
        throw new Error('boom')
      })
      const r = await run()

      await r.send(agent(), 'go')

      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agent', label: 'go' }))
    })

    it('records nothing when no tokens were spent', async () => {
      const r = await run()
      await r.send(agent(), 'go')
      expect(recordUsage).not.toHaveBeenCalled()
    })
  })

  describe('test-run accounting', () => {
    it('writes a compact run row for a successful turn', async () => {
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'text-start', blockKey: 'b1' } as LoopEvent)
        opts.onEvent({ kind: 'text-delta', blockKey: 'b1', delta: 'done' } as LoopEvent)
        opts.onUsage(usage(10, 5))
      })
      const r = await run()

      await r.send(agent(), 'go')
      await Promise.resolve()

      const row = inserted.find(i => i.table === 'agent_runs')!.row
      expect(row).toMatchObject({ agent_id: 'a1', user_id: 'u1', kind: 'test', status: 'ok', summary: 'done' })
      expect(row.usage).toBeTruthy()
    })

    it('stamps model usage on the assistant message (output is what the chip will show)', async () => {
      const spent = { inputTokens: 2_000, outputTokens: 80, cacheReadTokens: 118_000, cacheWriteTokens: 0 }
      runLoop.mockImplementation(async (opts: LoopOpts) => {
        opts.onEvent({ kind: 'text-start', blockKey: 'b1' } as LoopEvent)
        opts.onEvent({ kind: 'text-delta', blockKey: 'b1', delta: 'ok' } as LoopEvent)
        opts.onUsage(spent)
      })
      const r = await run()
      await r.send(agent(), 'go')
      expect(r.messagesFor('a1')[1]!.usage).toEqual(spent)
    })

    it('writes an error row carrying the message', async () => {
      runLoop.mockImplementation(async () => { throw new Error('bad gateway') })
      const r = await run()

      await r.send(agent(), 'go')
      await Promise.resolve()

      expect(inserted.find(i => i.table === 'agent_runs')!.row).toMatchObject({ status: 'error', error: 'bad gateway' })
    })

    it('leaves usage null when nothing was spent', async () => {
      const r = await run()
      await r.send(agent(), 'go')
      await Promise.resolve()

      expect(inserted.find(i => i.table === 'agent_runs')!.row.usage).toBeNull()
    })

    // Privacy mode has no server runs at all, and accounting must never be the
    // thing that breaks a chat.
    it('writes nothing in privacy mode, and swallows a write failure', async () => {
      isCloudMode.mockReturnValue(false)
      const r = await run()
      await r.send(agent(), 'go')
      expect(inserted).toEqual([])

      isCloudMode.mockReturnValue(true)
      insertError = { message: 'no such table' }
      r.reset('a1')
      await expect(r.send(agent(), 'go')).resolves.toBeUndefined()
      expect(r.statusFor('a1')).toBe('idle')
    })
  })
})
