// A turn on the user's OWN key runs its tool loop in this tab, so the server keeps nothing of
// it. The tab keeps it instead: after every completed round (and at the failure) the request,
// the loop, the files and the timeline go to this device's resume store, and Retry continues
// the loop from there — files, rows and all — instead of paying for the whole turn again.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { clearLocalBuildResume, hasLocalBuildResume, loadLocalBuildResume } from '~/widgets/buildResume'
import type { LoopCheckpoint } from '~/codegen/widgetToolLoop'

mockNuxtImport('useSupabaseClient', () => () => ({ rpc: vi.fn(async () => ({ data: null, error: null })) }))
// The mode stays what the test set: a BYOK turn.
vi.mock('~/composables/codegen/useAiProviderPrompt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/codegen/useAiProviderPrompt')>()),
  settleAiMode: vi.fn(async () => {})
}))

type StreamOpts = {
  executeTool: (name: string, input: Record<string, unknown>) => Promise<unknown>
  onToolStart?: (e: { id?: string; name: string; input: Record<string, unknown> }) => void
  onToolEnd?: (e: { id?: string; name: string; input: Record<string, unknown>; ok: boolean; result: string; ms: number }) => void
  onThinking?: (d: string) => void
  onText: (full: string) => void
  slice?: { resume?: LoopCheckpoint & { note?: string }; onCheckpoint?: (cp: LoopCheckpoint) => void }
}
/** The scripted in-browser loop: each call runs the next script against the real options. */
const script = vi.hoisted(() => ({ runs: [] as ((o: StreamOpts) => Promise<string>)[], seen: [] as StreamOpts[] }))
vi.mock('~/composables/codegen/useAnthropicStream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/codegen/useAnthropicStream')>()),
  streamCompletion: vi.fn(async (o: StreamOpts) => {
    script.seen.push(o)
    return script.runs.shift()!(o)
  })
}))

const loop = (rounds: number): LoopCheckpoint => ({
  v: 1, tail: [{ role: 'assistant', content: [{ type: 'text', text: `round ${rounds}` }] }], rounds, roundNo: rounds, budget: 50, buildBudget: 64,
  spawned: 0, spawnedBuild: 0, lastTodos: null, lastTurnText: '', probed: [], thoughtBefore: true
})
const WID = 'w-byok-resume'
const request = [{ role: 'user' as const, content: 'a crypto punk city' }]

beforeEach(async () => {
  useApiKey().setMode('private')
  script.runs = []
  script.seen = []
  await clearLocalBuildResume(WID)
})

describe('useWidgetAI.chat — BYOK saved work', () => {
  it('saves every round and the failure on this device, then continues from it on Retry', async () => {
    const ai = useWidgetAI(WID)
    // Attempt 1: writes a file in round 1 (checkpointed), thinks, then the provider fails.
    script.runs.push(async (o) => {
      o.onThinking?.('lay out the streets')
      o.onToolStart?.({ id: 't1', name: 'write_file', input: { path: 'lib/city.js' } })
      await o.executeTool('write_file', { path: 'lib/city.js', content: 'export const city = 1\n' })
      o.onToolEnd?.({ id: 't1', name: 'write_file', input: { path: 'lib/city.js' }, ok: true, result: 'Wrote lib/city.js', ms: 1 })
      o.slice?.onCheckpoint?.(loop(1))
      await o.executeTool('write_file', { path: 'index.js', content: 'export function render(ctx) {}\n' })
      throw new Error('529 Overloaded')
    })
    await expect(ai.chat({ apiMessages: request, turnId: 'turn-1', userText: 'a crypto punk city' })).rejects.toThrow('Overloaded')
    expect(hasLocalBuildResume('turn-1')).toBe(true)

    const saved = (await loadLocalBuildResume(WID, 'turn-1'))!
    expect(saved.apiMessages).toEqual(request)
    expect(saved.loop.rounds).toBe(1)
    // The files as they stand at the failure — the one written after the checkpoint too.
    expect(saved.files!.map((f) => f.path).sort()).toEqual(['index.js', 'lib/city.js'])
    expect(saved.events.some((e) => e.type === 'tool')).toBe(true)
    expect(saved.thinking).toContain('lay out the streets')
    expect(saved.failure).toContain('Overloaded')

    // Retry: the loop resumes from the save, told why, and nothing is redone.
    script.runs.push(async (o) => {
      o.onText('Built the city.')
      return 'Built the city.'
    })
    const out = await ai.chat({ apiMessages: request, turnId: 'turn-2', userText: 'a crypto punk city', resume: saved })
    const resumed = script.seen[1]!.slice!.resume!
    expect(resumed.rounds).toBe(1)
    expect(resumed.note).toContain('pressed Retry')
    expect(resumed.note).toContain('Overloaded')
    expect(resumed.note).toContain('lib/city.js')
    // The continued turn commits the work it continued, even though it wrote nothing new…
    expect(out.files!.map((f) => f.path).sort()).toEqual(['index.js', 'lib/city.js'])
    expect(out.code).toContain('render')
    // …and its timeline is the first attempt's rows, the retry marker, then the answer.
    expect(out.events.some((e) => e.type === 'tool')).toBe(true)
    expect(out.events.find((e) => e.type === 'slice')).toMatchObject({ reason: 'retry' })
    expect(out.thinking).toContain('lay out the streets')
    // Finished: nothing left to continue.
    expect(await loadLocalBuildResume(WID, 'turn-2')).toBeNull()
  })

  it('a stopped turn is saved too, so Retry continues it', async () => {
    const ai = useWidgetAI(WID)
    script.runs.push(async (o) => {
      o.slice?.onCheckpoint?.(loop(2))
      ai.abort('turn-s')
      throw new Error('The operation was aborted')
    })
    await expect(ai.chat({ apiMessages: request, turnId: 'turn-s', userText: 'x' })).rejects.toThrow()
    expect((await loadLocalBuildResume(WID, 'turn-s'))).toMatchObject({ failure: 'it was stopped', loop: { rounds: 2 } })
  })

  it('a platform turn saves nothing here — the server keeps it', async () => {
    useApiKey().setMode('platform')
    const ai = useWidgetAI(WID)
    script.runs.push(async (o) => {
      expect(o.slice).toBeUndefined()
      throw new Error('boom')
    })
    await expect(ai.chat({ apiMessages: request, turnId: 'turn-p', userText: 'x' })).rejects.toThrow()
    expect(await loadLocalBuildResume(WID, 'turn-p')).toBeNull()
    expect(useWidgetGeneration(WID).generating.value).toBe(false)
  })
})
