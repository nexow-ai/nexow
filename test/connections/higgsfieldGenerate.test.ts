// @vitest-environment node
//
// The client half of "Generate with Higgsfield…" (app/connections/higgsfieldGenerate.ts):
// it sends the stored credential (key ID + secret) with every call, polls until a
// terminal state, and turns the download into a File the canvas uploads like a
// picked one.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { downloadGeneration, submitGeneration, waitForGeneration } from '~/connections/higgsfieldGenerate'
import type { ProviderConnection } from '~/connections/providers/lib/types'

const REQ = 'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff'
const conn: ProviderConnection = { providerId: 'higgsfield', apiKey: 'kid', meta: { secret: 'ksec' } }
const $fetchMock = vi.fn()
const fetchMock = vi.fn()

beforeEach(() => {
  $fetchMock.mockReset()
  fetchMock.mockReset()
  vi.stubGlobal('$fetch', $fetchMock)
  vi.stubGlobal('fetch', fetchMock)
})

describe('higgsfieldGenerate', () => {
  it('submits with both credential parts', async () => {
    $fetchMock.mockResolvedValue({ requestId: REQ })
    expect(await submitGeneration(conn, { kind: 'image', prompt: 'a fox', aspectRatio: '1:1' })).toBe(REQ)
    expect($fetchMock).toHaveBeenCalledWith('/api/connections/higgsfield', {
      method: 'POST',
      body: { op: 'submit', apiKey: 'kid', secret: 'ksec', kind: 'image', prompt: 'a fox', aspectRatio: '1:1' }
    })
  })

  it('polls through queued and in_progress to completed, reporting each', async () => {
    $fetchMock
      .mockResolvedValueOnce({ status: 'queued', error: null })
      .mockResolvedValueOnce({ status: 'in_progress', error: null })
      .mockResolvedValueOnce({ status: 'completed', error: null })
    const seen: string[] = []
    await waitForGeneration(conn, REQ, { intervalMs: 1, onStatus: (s) => seen.push(s) })
    expect(seen).toEqual(['queued', 'in_progress', 'completed'])
  })

  it("stops on a terminal failure with Higgsfield's reason", async () => {
    $fetchMock.mockResolvedValueOnce({ status: 'nsfw', error: 'Rejected by moderation' })
    await expect(waitForGeneration(conn, REQ, { intervalMs: 1 })).rejects.toThrow('Rejected by moderation')
  })

  it('stops waiting when aborted', async () => {
    $fetchMock.mockResolvedValue({ status: 'in_progress', error: null })
    const ctl = new AbortController()
    const wait = waitForGeneration(conn, REQ, { intervalMs: 10_000, signal: ctl.signal })
    await new Promise((r) => setTimeout(r, 5))
    ctl.abort()
    await expect(wait).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('shows the route’s message, not the ofetch wrapper', async () => {
    $fetchMock.mockRejectedValue(Object.assign(new Error('[POST] "/api/connections/higgsfield": 402'), { data: { message: 'Not enough credits' } }))
    await expect(submitGeneration(conn, { kind: 'video', prompt: 'x', duration: 5 })).rejects.toThrow(/^Not enough credits$/)
  })

  it('downloads into a typed File named after the request', async () => {
    fetchMock.mockResolvedValue(new Response(new Blob([new Uint8Array([1, 2])], { type: 'video/mp4' }), { status: 200 }))
    const ctl = new AbortController()
    const file = await downloadGeneration(conn, REQ, 'video', ctl.signal)
    expect(file.name).toBe('higgsfield-video-d7e6c0f3.mp4')
    expect(file.type).toBe('video/mp4')
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ op: 'download', apiKey: 'kid', secret: 'ksec', requestId: REQ })
    expect(init.signal).toBe(ctl.signal)
  })

  it('aborts the download fetch when the signal fires', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    }))
    const ctl = new AbortController()
    const download = downloadGeneration(conn, REQ, 'image', ctl.signal)
    ctl.abort()
    await expect(download).rejects.toMatchObject({ name: 'AbortError' })
  })
})
