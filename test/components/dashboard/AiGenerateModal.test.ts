// "Generate…" — the modal: on a Nexow model it generates on credits and hands the canvas a
// stored URL; on Higgsfield (the user's own key) it submits, waits, downloads and hands
// the canvas a File.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import AiGenerateModal from '~/components/dashboard/AiGenerateModal.vue'
import { useAiModel } from '~/composables/ai/useAiModel'
import type { ProviderConnection } from '~/connections/providers/lib/types'

const state = vi.hoisted(() => ({ conn: null as ProviderConnection | null, signedIn: true }))
const gen = vi.hoisted(() => ({
  submit: vi.fn(async () => 'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff'),
  wait: vi.fn(async (_conn: unknown, _requestId: string, _opts?: { signal?: AbortSignal }) => {}),
  download: vi.fn(async () => new File([new Uint8Array([1])], 'higgsfield-image-d7e6c0f3.png', { type: 'image/png' })),
  media: vi.fn(async () => ({ url: 'https://cdn.example/ai-1.png', mediaType: 'image/png', credits: 107 }))
}))
const { openVenueConnector } = vi.hoisted(() => ({ openVenueConnector: vi.fn() }))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ ensureLoaded: vi.fn(async () => {}), runtimeConnFor: () => state.conn, connectionsForVenue: () => (state.conn ? [{ credentials: {} }] : []) })
}))
vi.mock('~/connections/higgsfieldGenerate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/connections/higgsfieldGenerate')>()),
  submitGeneration: gen.submit,
  waitForGeneration: gen.wait,
  downloadGeneration: gen.download
}))
vi.mock('~/ai/media', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/ai/media')>()),
  generateMedia: gen.media
}))
vi.mock('~/composables/account/useUsage', () => ({ recordUsage: vi.fn(async () => {}) }))
mockNuxtImport('useVenueConnectorLink', () => () => ({ openVenueConnector, openConnectorsTab: vi.fn() }))
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: ref(state.signedIn) }))
mockNuxtImport('useCredits', () => () => ({ refresh: vi.fn() }))

beforeEach(() => {
  state.conn = null
  state.signedIn = true
  vi.clearAllMocks()
  useAiModel('media-image', 'image').ref.value = 'nexow:google/gemini-nano-banana-2.1'
})

function mount() {
  return mountSuspended(AiGenerateModal, { props: { open: true }, attachTo: document.body })
}

// UModal teleports its body; query the document, last match wins.
function last<T extends Element>(sel: string): T | undefined {
  const all = document.querySelectorAll<T>(sel)
  return all[all.length - 1]
}

async function submit(text: string) {
  const textarea = last<HTMLTextAreaElement>('textarea')!
  textarea.value = text
  textarea.dispatchEvent(new Event('input'))
  await flushPromises()
  last<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
}

describe('AiGenerateModal', () => {
  it('generates on a Nexow model and hands the stored URL to the host, then closes', async () => {
    const w = await mount()
    await submit('a fox in the snow')

    expect(gen.media).toHaveBeenCalledWith(
      { kind: 'image', model: 'google/gemini-nano-banana-2.1', prompt: 'a fox in the snow', aspectRatio: '1:1' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(gen.submit).not.toHaveBeenCalled()
    expect(w.emitted('generated')?.[0]).toEqual(['image', 'https://cdn.example/ai-1.png'])
    expect(w.emitted('update:open')?.at(-1)).toEqual([false])
    w.unmount()
  })

  it('asks a signed-out user to sign in for Nexow models', async () => {
    state.signedIn = false
    const w = await mount()
    expect(last('form')).toBeUndefined()
    w.unmount()
  })

  it('generates on Higgsfield and hands the file to the host', async () => {
    state.conn = { providerId: 'higgsfield', apiKey: 'kid', meta: { secret: 'ksec' } }
    useAiModel('media-image', 'image').ref.value = 'higgsfield:soul'
    const w = await mount()
    await submit('a fox in the snow')

    expect(gen.submit).toHaveBeenCalledWith(state.conn, { kind: 'image', prompt: 'a fox in the snow', aspectRatio: '1:1' })
    expect(gen.media).not.toHaveBeenCalled()
    const generated = w.emitted('generated')
    expect(generated?.[0]?.[0]).toBe('image')
    expect((generated?.[0]?.[1] as File).name).toBe('higgsfield-image-d7e6c0f3.png')
    w.unmount()
  })

  it('does not emit generated when the modal is closed during the wait', async () => {
    state.conn = { providerId: 'higgsfield', apiKey: 'kid', meta: { secret: 'ksec' } }
    useAiModel('media-image', 'image').ref.value = 'higgsfield:soul'
    let resolveWait!: () => void
    gen.wait.mockImplementationOnce((_c, _id, opts?: { signal?: AbortSignal }) => new Promise<void>((resolve, reject) => {
      resolveWait = resolve
      opts?.signal?.addEventListener('abort', () => reject(new DOMException('Stopped waiting', 'AbortError')), { once: true })
    }))
    const w = await mount()
    await submit('a fox in the snow')

    await w.setProps({ open: false })
    await flushPromises()
    resolveWait()
    await flushPromises()

    expect(gen.download).not.toHaveBeenCalled()
    expect(w.emitted('generated')).toBeUndefined()
    w.unmount()
  })
})
