// Opening a PDF: a failure the file can't explain (pdf.js or its worker didn't load, the
// download dropped) retries once by itself and then offers Try again. A File widget opens
// while the rest of the page boots, so a one-off failure there must not stick until the
// next reload. A password-protected or broken file fails the same way every time and is
// not retried.
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PdfFile from '~/components/files/PdfFile.client.vue'
import type { AssetPointer } from '~/widgets/assets'

const { openPdf } = vi.hoisted(() => ({ openPdf: vi.fn() }))

vi.mock('~/files/pdfRender', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/files/pdfRender')>()),
  openPdf: (data: ArrayBuffer) => openPdf(data)
}))

const pointer: AssetPointer = {
  $asset: 1, name: 'report.pdf', kind: 'pdf', mime: 'application/pdf', size: 4, sha256: 'b'.repeat(64), ext: 'pdf', owner: ''
}

function fakeOpened() {
  const page = { view: [0, 0, 300, 200], userUnit: 1, rotate: 0 }
  const doc = { numPages: 1, getPage: async () => page }
  return { task: { destroy: vi.fn(async () => {}) }, doc }
}

function namedError(name: string): Error {
  const err = new Error(name)
  err.name = name
  return err
}

async function until(check: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function mountPdf() {
  const loadBytes = vi.fn(async () => new ArrayBuffer(4))
  const errors: string[] = []
  const Host = defineComponent({
    render: () => h('div', { style: 'height: 600px' }, [h(PdfFile, {
      pointer,
      url: null,
      loadBytes,
      editing: false,
      compact: true,
      onError: (message: string) => errors.push(message)
    })])
  })
  const wrapper = await mountSuspended(Host)
  return { wrapper, loadBytes, errors }
}

describe('PdfFile opening', () => {
  let warn: MockInstance<typeof console.warn>

  beforeEach(() => {
    openPdf.mockReset()
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
  })

  it('retries a failed open once by itself and logs what went wrong', async () => {
    const cause = new TypeError('Failed to fetch dynamically imported module')
    openPdf.mockRejectedValueOnce(cause).mockResolvedValueOnce(fakeOpened())
    const { wrapper, loadBytes, errors } = await mountPdf()

    await until(() => wrapper.text().includes('1 / 1'))
    expect(openPdf).toHaveBeenCalledTimes(2)
    expect(loadBytes).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('could not be opened')
    expect(errors).toEqual([])
    expect(warn).toHaveBeenCalledWith('[nexow] PDF could not be opened', 'report.pdf', cause)
  })

  it('shows Try again after the retry fails too, and clears the error once it opens', async () => {
    openPdf.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(fakeOpened())
    const { wrapper, errors } = await mountPdf()

    await until(() => wrapper.text().includes('This PDF could not be opened.'))
    expect(openPdf).toHaveBeenCalledTimes(2)
    expect(errors).toEqual(['This PDF could not be opened.'])

    const button = wrapper.findAll('button').find((b) => b.text() === 'Try again')
    expect(button).toBeTruthy()
    await button!.trigger('click')

    await until(() => wrapper.text().includes('1 / 1'))
    expect(openPdf).toHaveBeenCalledTimes(3)
    expect(errors).toEqual(['This PDF could not be opened.', ''])
  })

  it('does not retry a file that is not a valid PDF', async () => {
    openPdf.mockRejectedValue(namedError('InvalidPDFException'))
    const { wrapper } = await mountPdf()

    await until(() => wrapper.text().includes('This file isn\'t a valid PDF.'))
    await new Promise((r) => setTimeout(r, 1000))
    expect(openPdf).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('button').some((b) => b.text() === 'Try again')).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })
})
