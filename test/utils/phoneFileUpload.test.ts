// @vitest-environment node
//
// Sending a file to the device speaks the player FileUpload worker's protocol.
import { describe, it, expect } from 'vitest'
import { PhoneUploadError, uploadChunkSize, uploadToPhone } from '~/utils/phones/fileUpload'

class FakeSocket {
  static last: FakeSocket | null = null
  sent: unknown[] = []
  binaryType = ''
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  closed = false
  constructor(public url: string) { FakeSocket.last = this }
  send(data: unknown) { this.sent.push(data) }
  close() { this.closed = true }
  reply(msg: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(msg) }) }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('uploadToPhone', () => {
  it('authenticates, announces the file, streams chunks on NEXT, and resolves on SUCCESS', async () => {
    const file = Object.assign(new Blob([new Uint8Array(12)]), { name: 'app.apk' })
    const progress: (number | null)[] = []
    const done = uploadToPhone({
      url: 'wss://dev/fileupload/',
      token: 'tok',
      file,
      onProgress: (p) => progress.push(p.fraction),
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket
    })
    const ws = FakeSocket.last!
    expect(ws.url).toBe('wss://dev/fileupload/')
    ws.onopen!()
    expect(ws.sent.slice(0, 2).map((m) => JSON.parse(String(m)))).toEqual([
      { type: 'token', token: 'tok' },
      { type: 'FILE_UPLOAD', name: 'app.apk', size: 12 }
    ])
    ws.reply({ type: 'FILE_UPLOAD', code: 'NEXT' })
    await tick()
    expect(ws.sent[2]).toBeInstanceOf(ArrayBuffer)
    expect((ws.sent[2] as ArrayBuffer).byteLength).toBe(12)
    ws.reply({ type: 'FILE_UPLOAD', code: 'NEXT' })
    await tick()
    expect(JSON.parse(String(ws.sent[3]))).toEqual({ type: 'FILE_UPLOAD', done: true })
    ws.reply({ type: 'FILE_UPLOAD', code: 'PROGRESS', value: 0.5 })
    ws.reply({ type: 'FILE_UPLOAD', code: 'SUCCESS' })
    await expect(done).resolves.toBeUndefined()
    expect(progress).toContain(0.5)
    expect(ws.closed).toBe(true)
  })

  it('rejects on FAIL and on a dropped socket', async () => {
    const file = Object.assign(new Blob(['x']), { name: 'a.txt' })
    const failing = uploadToPhone({ url: 'wss://d', token: 't', file, socketFactory: (u) => new FakeSocket(u) as unknown as WebSocket })
    FakeSocket.last!.reply({ type: 'FILE_UPLOAD', code: 'FAIL' })
    await expect(failing).rejects.toMatchObject({ code: 'failed' })
    const dropped = uploadToPhone({ url: 'wss://d', token: 't', file, socketFactory: (u) => new FakeSocket(u) as unknown as WebSocket })
    FakeSocket.last!.onclose!()
    await expect(dropped).rejects.toBeInstanceOf(PhoneUploadError)
  })

  it('can be cancelled', async () => {
    const ctrl = new AbortController()
    const file = Object.assign(new Blob(['x']), { name: 'a.txt' })
    const upload = uploadToPhone({ url: 'wss://d', token: 't', file, signal: ctrl.signal, socketFactory: (u) => new FakeSocket(u) as unknown as WebSocket })
    ctrl.abort()
    await expect(upload).rejects.toMatchObject({ code: 'aborted' })
  })

  it('chunks like the plugin: a tenth of the file, between 5 and 75 MB', () => {
    expect(uploadChunkSize(1_000)).toBe(5_000_000)
    expect(uploadChunkSize(200_000_000)).toBe(20_000_000)
    expect(uploadChunkSize(5_000_000_000)).toBe(75_000_000)
  })
})
