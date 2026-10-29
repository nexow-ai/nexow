// Higgsfield generation proxy behind "Generate with Higgsfield…" on the canvas —
// see ../../utils/higgsfield for the models and the request lifecycle.
//
//   { op: 'submit', apiKey, secret, kind, prompt, aspectRatio?, duration? } → { requestId }
//   { op: 'status', apiKey, secret, requestId }  → { status, mediaKind, error }
//   { op: 'download', apiKey, secret, requestId } → the finished file's bytes
//
// The credential is the caller's own (their connection), used for the one call and
// dropped. Higgsfield asks that it never be used from browser code, which is why
// even polling comes through here. Sits under /api/connections/*, so the shared
// per-IP `connection` rate limit covers it.

import {
  HIGGSFIELD_MAX_MEDIA_BYTES,
  HiggsfieldError,
  higgsfieldStatus,
  higgsfieldSubmitBody,
  isHiggsfieldRequestId,
  submitHiggsfield
} from '../../utils/higgsfield'

interface HiggsfieldBody {
  op?: string
  apiKey?: string
  secret?: string
  kind?: unknown
  prompt?: unknown
  aspectRatio?: unknown
  duration?: unknown
  requestId?: unknown
}

const MEDIA_TYPE = /^(image|video)\//i

export default defineEventHandler(async (event) => {
  const body = await readBody<HiggsfieldBody>(event)
  const apiKey = String(body?.apiKey ?? '').trim()
  const secret = String(body?.secret ?? '').trim()
  if (!apiKey || !secret) throw createError({ statusCode: 400, statusMessage: 'A Higgsfield API key ID and secret are required' })

  try {
    if (body.op === 'submit') {
      let submit: ReturnType<typeof higgsfieldSubmitBody>
      try {
        submit = higgsfieldSubmitBody(body.kind, body)
      } catch (err) {
        throw createError({ statusCode: 400, statusMessage: (err as Error).message })
      }
      return { requestId: await submitHiggsfield(apiKey, secret, submit.kind, submit.body) }
    }

    if (!isHiggsfieldRequestId(body.requestId)) throw createError({ statusCode: 400, statusMessage: 'A Higgsfield request id is required' })

    const state = await higgsfieldStatus(apiKey, secret, body.requestId)
    if (body.op === 'status') return { status: state.status, mediaKind: state.mediaKind, error: state.error }

    if (body.op === 'download') {
      if (state.status !== 'completed' || !state.mediaUrl) {
        throw createError({ statusCode: 409, statusMessage: state.error ?? `The generation is ${state.status.replace('_', ' ')}, not finished` })
      }
      const file = await fetch(state.mediaUrl, { signal: AbortSignal.timeout(60_000) }).catch(() => null)
      if (!file?.ok || !file.body) throw createError({ statusCode: 502, statusMessage: `Could not fetch the generated file${file ? ` (HTTP ${file.status})` : ''}` })
      const type = file.headers.get('content-type') ?? ''
      if (!MEDIA_TYPE.test(type)) throw createError({ statusCode: 502, statusMessage: 'The generated file is not an image or a video' })
      const length = Number(file.headers.get('content-length') ?? 0)
      if (length > HIGGSFIELD_MAX_MEDIA_BYTES) throw createError({ statusCode: 413, statusMessage: 'The generated file is over 50 MB' })
      setResponseHeader(event, 'content-type', type)
      if (length) setResponseHeader(event, 'content-length', length)
      setResponseHeader(event, 'cache-control', 'no-store')
      return file.body
    }

    throw createError({ statusCode: 400, statusMessage: 'op must be submit, status or download' })
  } catch (err) {
    if (err instanceof HiggsfieldError) throw createError({ statusCode: err.status, statusMessage: err.message })
    throw err
  }
})
