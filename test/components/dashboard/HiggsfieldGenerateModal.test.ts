// "Generate with Higgsfield…" — the modal: with no credential it sends you to the
// connector; with one it submits, waits, downloads and hands the canvas a File.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import HiggsfieldGenerateModal from '~/components/dashboard/HiggsfieldGenerateModal.vue'
import type { ProviderConnection } from '~/connections/providers/lib/types'

const state = vi.hoisted(() => ({ conn: null as ProviderConnection | null }))
const gen = vi.hoisted(() => ({
  submit: vi.fn(async () => 'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff'),
  wait: vi.fn(async (_conn: unknown, _requestId: string, _opts?: { signal?: AbortSignal }) => {}),
  download: vi.fn(async () => new File([new Uint8Array([1])], 'higgsfield-image-d7e6c0f3.png', { type: 'image/png' }))
}))
const { openVenueConnector } = vi.hoisted(() => ({ openVenueConnector: vi.fn() }))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ ensureLoaded: vi.fn(async () => {}), runtimeConnFor: () => state.conn })
}))
vi.mock('~/connections/higgsfieldGenerate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/connections/higgsfieldGenerate')>()),
  submitGeneration: gen.submit,
  waitForGeneration: gen.wait,
  downloadGeneration: gen.download
}))
mockNuxtImport('useVenueConnectorLink', () => () => ({ openVenueConnector }))

beforeEach(() => {
  state.conn = null
  vi.clearAllMocks()
})

function mount() {
  return mountSuspended(HiggsfieldGenerateModal, { props: { open: true }, attachTo: document.body })
}

// UModal teleports its body; query the document, last match wins.
function last<T extends Element>(sel: string): T | undefined {
  const all = document.querySelectorAll<T>(sel)
  return all[all.length - 1]
}

describe('HiggsfieldGenerateModal', () => {
  it('sends you to the Higgsfield connector when no credential is stored', async () => {
    const w = await mount()
    const btn = [...document.querySelectorAll('button')].reverse().find((b) => b.textContent?.includes('Connect Higgsfield'))
    expect(btn).toBeTruthy()
    btn!.click()
    expect(openVenueConnector).toHaveBeenCalledWith('higgsfield')
    w.unmount()
  })

  it('generates an image and hands the file to the host, then closes', async () => {
    state.conn = { providerId: 'higgsfield', apiKey: 'kid', meta: { secret: 'ksec' } }
    const w = await mount()
    const textarea = last<HTMLTextAreaElement>('textarea')!
    textarea.value = 'a fox in the snow'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()
    last<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    expect(gen.submit).toHaveBeenCalledWith(state.conn, { kind: 'image', prompt: 'a fox in the snow', aspectRatio: '1:1' })
    expect(gen.download).toHaveBeenCalledWith(
      state.conn,
      'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff',
      'image',
      expect.any(AbortSignal)
    )
    const generated = w.emitted('generated')
    expect(generated?.[0]?.[0]).toBe('image')
    expect((generated?.[0]?.[1] as File).name).toBe('higgsfield-image-d7e6c0f3.png')
    expect(w.emitted('update:open')?.at(-1)).toEqual([false])
    w.unmount()
  })

  it('does not emit generated when the modal is closed during the wait', async () => {
    state.conn = { providerId: 'higgsfield', apiKey: 'kid', meta: { secret: 'ksec' } }
    let resolveWait!: () => void
    gen.wait.mockImplementationOnce((_c, _id, opts?: { signal?: AbortSignal }) => new Promise<void>((resolve, reject) => {
      resolveWait = resolve
      opts?.signal?.addEventListener('abort', () => reject(new DOMException('Stopped waiting', 'AbortError')), { once: true })
    }))
    const w = await mount()
    const textarea = last<HTMLTextAreaElement>('textarea')!
    textarea.value = 'a fox in the snow'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()
    last<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    await w.setProps({ open: false })
    await flushPromises()
    resolveWait()
    await flushPromises()

    expect(gen.download).not.toHaveBeenCalled()
    expect(w.emitted('generated')).toBeUndefined()
    w.unmount()
  })
})
