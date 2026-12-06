// A resumable upload to Supabase Storage over TUS (the protocol Storage speaks at
// /storage/v1/upload/resumable) — for files too big to trust to one request, like a room
// live session's recording (up to ~230 MB). A dropped connection costs one 6 MB chunk, not
// the whole file: the upload asks the server where it got to and carries on from there.
//
// Hand-rolled rather than tus-js-client: create + PATCH chunks + HEAD to resume is all we
// need, and it keeps a dependency out of the bundle. Supabase's rules (their docs): chunks
// of exactly 6 MB (the last one shorter), a Bearer access token, the project's key as
// `apikey`, and the direct storage hostname for large files.

import { sleep as defaultSleep } from '#shared/utils/time'

export const TUS_CHUNK_BYTES = 6 * 1024 * 1024
const DEFAULT_RETRY_DELAYS = [0, 3000, 5000, 10_000, 20_000]

export interface ResumableUploadInput {
  /** The project URL (https://<ref>.supabase.co). */
  supabaseUrl: string
  /** The signed-in user's access token (Storage RLS runs as them). */
  accessToken: string
  /** The project's publishable / anon key. */
  apiKey?: string
  bucket: string
  objectName: string
  file: Blob
  contentType: string
  cacheControl?: string
  upsert?: boolean
  onProgress?: (sent: number, total: number) => void
  retryDelays?: number[]
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

export class ResumableUploadError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** The TUS endpoint, on the direct storage hostname for hosted projects. Pure. */
export function tusEndpoint(supabaseUrl: string): string {
  const url = new URL(supabaseUrl)
  const hosted = /^([a-z0-9]+)\.supabase\.co$/.exec(url.hostname)
  if (hosted) url.hostname = `${hosted[1]}.storage.supabase.co`
  return `${url.origin}/storage/v1/upload/resumable`
}

function base64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/** TUS `Upload-Metadata`: `key base64(value)` pairs. Pure. */
export function tusMetadata(meta: Record<string, string>): string {
  return Object.entries(meta).map(([k, v]) => `${k} ${base64(v)}`).join(',')
}

/** Errors worth retrying: the network, the server having a bad moment, a lock or offset race. */
function retryable(status: number): boolean {
  return status === 0 || status === 409 || status === 423 || status === 429 || status >= 500
}

/** Upload `input.file`; resolves once Storage holds all of it. */
export async function uploadResumable(input: ResumableUploadInput): Promise<void> {
  const doFetch = input.fetchImpl ?? fetch
  const sleep = input.sleep ?? defaultSleep
  const delays = input.retryDelays ?? DEFAULT_RETRY_DELAYS
  const endpoint = tusEndpoint(input.supabaseUrl)
  const auth: Record<string, string> = {
    'Tus-Resumable': '1.0.0',
    authorization: `Bearer ${input.accessToken}`,
    ...(input.apiKey ? { apikey: input.apiKey } : {})
  }
  const total = input.file.size

  async function call(url: string, init: RequestInit): Promise<Response | null> {
    try {
      return await doFetch(url, init)
    } catch {
      return null
    }
  }

  // 1. Create the upload.
  const created = await call(endpoint, {
    method: 'POST',
    headers: {
      ...auth,
      'Upload-Length': String(total),
      'Upload-Metadata': tusMetadata({
        bucketName: input.bucket,
        objectName: input.objectName,
        contentType: input.contentType,
        cacheControl: input.cacheControl ?? '3600'
      }),
      ...(input.upsert ? { 'x-upsert': 'true' } : {})
    }
  })
  if (!created || created.status !== 201) {
    throw new ResumableUploadError(created?.status ?? 0, 'create_failed')
  }
  const location = created.headers.get('Location')
  if (!location) throw new ResumableUploadError(created.status, 'no_location')
  const uploadUrl = new URL(location, endpoint).toString()

  // 2. Send the chunks, resuming from the server's offset after a failure.
  let offset = 0
  let failures = 0
  input.onProgress?.(0, total)
  while (offset < total) {
    const chunk = input.file.slice(offset, Math.min(offset + TUS_CHUNK_BYTES, total))
    const res = await call(uploadUrl, {
      method: 'PATCH',
      headers: { ...auth, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
      body: chunk
    })
    if (res && res.status === 204) {
      const next = Number(res.headers.get('Upload-Offset'))
      offset = Number.isFinite(next) && next > offset ? next : offset + chunk.size
      failures = 0
      input.onProgress?.(offset, total)
      continue
    }
    const status = res?.status ?? 0
    if (!retryable(status) || failures >= delays.length) throw new ResumableUploadError(status, 'chunk_failed')
    await sleep(delays[failures]!)
    failures++
    // Where did the server get to? (A chunk may have landed before the connection dropped.)
    const head = await call(uploadUrl, { method: 'HEAD', headers: auth })
    const known = Number(head?.headers.get('Upload-Offset'))
    if (head && head.ok && Number.isFinite(known)) offset = known
  }
}
