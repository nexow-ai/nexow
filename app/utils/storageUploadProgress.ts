// Upload a file to Supabase Storage with progress.
//
// supabase-js uploads through fetch, which reports nothing until the response: a video
// sat at 0% (or behind a bare spinner) for its whole upload and read as stuck. This sends
// the very request `uploadToSignedUrl` sends — a multipart PUT to a signed upload URL,
// the storage RLS having decided when the URL was signed, exactly as for a direct upload —
// through XMLHttpRequest, whose `upload.onprogress` does report.
//
// Without `onProgress`, or for a small file (where progress has nothing to show and a
// signed-URL round trip only adds latency), it is the plain `upload()`.
import type { SupabaseClient } from '@supabase/supabase-js'

export interface ProgressUploadOptions {
  contentType?: string
  cacheControl?: string
  upsert?: boolean
  /** Fraction sent, 0 to 1 (held just under 1 until the server has answered). */
  onProgress?: (fraction: number) => void
}

/** Below this, a file goes up in one plain request: it is done before a bar could move. */
export const PROGRESS_MIN_BYTES = 1024 * 1024

export async function uploadWithProgress(
  // Any client: callers pass their typed one.
  client: SupabaseClient<any, any, any>,
  bucket: string,
  path: string,
  file: Blob,
  options: ProgressUploadOptions = {}
): Promise<{ error: Error | null }> {
  const { contentType, cacheControl = '3600', upsert = false, onProgress } = options
  const api = client.storage.from(bucket)
  if (!onProgress || file.size < PROGRESS_MIN_BYTES || typeof XMLHttpRequest === 'undefined') {
    const { error } = await api.upload(path, file, { cacheControl, contentType, upsert })
    if (!error) onProgress?.(1)
    return { error: error ?? null }
  }

  const { data, error } = await api.createSignedUploadUrl(path, { upsert })
  if (error || !data) return { error: error ?? new Error('no signed upload url') }

  const body = new FormData()
  body.append('cacheControl', cacheControl)
  const typed = contentType && file.type !== contentType ? new Blob([file], { type: contentType }) : file
  body.append('', typed)

  return await new Promise((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', data.signedUrl)
    // The headers supabase-js itself sends (apikey + the session's bearer).
    const headers = (api as unknown as { headers?: Record<string, string> }).headers ?? {}
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== 'content-type') xhr.setRequestHeader(key, value)
    }
    xhr.setRequestHeader('x-upsert', String(upsert))
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(0.98, event.loaded / event.total))
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1)
        resolve({ error: null })
      } else {
        resolve({ error: new Error(`upload failed (${xhr.status}): ${xhr.responseText.slice(0, 200)}`) })
      }
    }
    xhr.onerror = () => resolve({ error: new Error('upload failed (network)') })
    xhr.onabort = () => resolve({ error: new Error('upload aborted') })
    xhr.send(body)
  })
}
