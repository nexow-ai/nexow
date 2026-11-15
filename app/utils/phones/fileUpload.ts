// Send a file to the Android device: an APK installs itself, anything else lands
// in the device's Download folder.
//
// The same protocol the Genymotion player's FileUpload plugin speaks (read from
// @genymotion/device-web-player 4.3.1 — its worker), so the handset can offer the
// feature with its own button, drop zone and progress instead of the plugin's
// unstyled modal:
//
//   open  wss://<instance file_upload_url>
//   send  {"type":"token","token":<player access token>}
//   send  {"type":"FILE_UPLOAD","name":…,"size":…}
//   recv  {"type":"FILE_UPLOAD","code":"NEXT"}      → send the next binary chunk,
//                                                    or {"type":"FILE_UPLOAD","done":true}
//   recv  {"type":"FILE_UPLOAD","code":"PROGRESS","value":0..1}
//   recv  {"type":"FILE_UPLOAD","code":"SUCCESS"|"FAIL"}
//
// `WebSocket` is injectable so the protocol is unit-tested without a network.

export interface UploadProgress {
  /** 0..1, as the device reports it (null until the first report). */
  fraction: number | null
  sentBytes: number
}

export interface UploadOptions {
  url: string
  token: string
  file: Blob & { name?: string }
  onProgress?: (p: UploadProgress) => void
  signal?: AbortSignal
  socketFactory?: (url: string) => WebSocket
}

const MB = 1000 * 1000

/** The plugin's chunk size: a tenth of the file, between 5 and 75 MB. */
export function uploadChunkSize(size: number): number {
  return Math.max(5 * MB, Math.min(0.1 * size, 75 * MB))
}

export class PhoneUploadError extends Error {
  code: 'socket' | 'failed' | 'aborted'
  constructor(code: 'socket' | 'failed' | 'aborted', message: string) {
    super(message)
    this.name = 'PhoneUploadError'
    this.code = code
  }
}

/** Upload `file` to the device. Resolves on the device's SUCCESS. */
export function uploadToPhone(opts: UploadOptions): Promise<void> {
  const open = opts.socketFactory ?? ((url: string) => new WebSocket(url))
  return new Promise<void>((resolve, reject) => {
    let socket: WebSocket
    try {
      socket = open(opts.url)
    } catch (err) {
      reject(new PhoneUploadError('socket', err instanceof Error ? err.message : 'Could not open the upload socket'))
      return
    }
    socket.binaryType = 'arraybuffer'
    let sent = 0
    let settled = false
    const finish = (err?: PhoneUploadError) => {
      if (settled) return
      settled = true
      opts.signal?.removeEventListener('abort', onAbort)
      try {
        socket.onclose = null
        socket.close()
      } catch {
        // already closed
      }
      if (err) reject(err)
      else resolve()
    }
    const onAbort = () => finish(new PhoneUploadError('aborted', 'Upload cancelled'))
    if (opts.signal?.aborted) {
      onAbort()
      return
    }
    opts.signal?.addEventListener('abort', onAbort)

    const sendNext = async () => {
      const size = opts.file.size
      if (sent >= size) {
        socket.send(JSON.stringify({ type: 'FILE_UPLOAD', done: true }))
        return
      }
      const end = Math.min(size, sent + uploadChunkSize(size))
      const chunk = await opts.file.slice(sent, end).arrayBuffer()
      sent = end
      if (!settled) socket.send(chunk)
      opts.onProgress?.({ fraction: null, sentBytes: sent })
    }

    socket.onopen = () => {
      socket.send(JSON.stringify({ type: 'token', token: opts.token }))
      socket.send(JSON.stringify({ type: 'FILE_UPLOAD', name: opts.file.name ?? 'file', size: opts.file.size }))
    }
    socket.onerror = () => finish(new PhoneUploadError('socket', 'The upload connection failed'))
    socket.onclose = () => finish(new PhoneUploadError('socket', 'The upload connection closed'))
    socket.onmessage = (event: MessageEvent) => {
      let msg: { type?: string; code?: string; value?: number } | null = null
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (msg?.type !== 'FILE_UPLOAD') return
      switch (msg.code) {
        case 'NEXT':
          void sendNext().catch(() => finish(new PhoneUploadError('failed', 'Could not read the file')))
          break
        case 'PROGRESS':
          opts.onProgress?.({ fraction: typeof msg.value === 'number' ? Math.max(0, Math.min(1, msg.value)) : null, sentBytes: sent })
          break
        case 'SUCCESS':
          finish()
          break
        case 'FAIL':
          finish(new PhoneUploadError('failed', 'The device could not process the file'))
          break
      }
    }
  })
}
