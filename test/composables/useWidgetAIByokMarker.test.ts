// The BYOK presence marker must only ever be announced for a turn that REALLY runs on the
// user's own key. Announced for a platform build, the marker took the turn's unique
// (user_id, turn_id) slot and the route could not create the durable job (no checkpoints,
// no slices, one request with a hard limit).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAiModel } from '~/composables/ai/useAiModel'
import { useWidgetAI } from '~/composables/codegen/useWidgetAI'

const rpc = vi.hoisted(() => vi.fn(async () => ({ data: null, error: null })))
mockNuxtImport('useSupabaseClient', () => () => ({ rpc }))

function doneStream() {
  const enc = new TextEncoder()
  const chunks = [enc.encode('Done.'), enc.encode('\x1e{"t":"done"}\n')]
  let i = 0
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { value: chunks[i++], done: false } : { value: undefined, done: true }) }) }, text: async () => '' }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useWidgetAI.chat — BYOK marker', () => {
  it('never announces a BYOK build for a turn on a Nexow model', async () => {
    useAiModel('builder').ref.value = 'nexow:anthropic/claude-haiku-5.5'
    vi.stubGlobal('fetch', vi.fn(async () => doneStream()))
    await useWidgetAI('w-marker').chat({ apiMessages: [{ role: 'user', content: 'a chart' }], turnId: 'turn-1', userText: 'a chart' })
    expect(rpc).not.toHaveBeenCalledWith('start_byok_widget_build', expect.anything())
  })
})
