// Image / video generation on Nexow's models (credits) — the canvas "Generate…" dialog
// and the Copilot's browser loop. See ../../utils/openrouterMedia for the lifecycle.
//
//   { op: 'start', kind, model, prompt, aspectRatio?, duration? } → MediaState
//   { op: 'poll', token }                                         → MediaState
//
// An image answers `completed` at once; a video answers `pending` with a token to poll.

import { requestUserId } from '../../utils/requestUser'
import { requirePlatformAiKey } from '../../utils/platformAi'
import { mediaRequest, pollMedia, startMedia } from '../../utils/openrouterMedia'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to use platform AI' })
  const key = requirePlatformAiKey(event)
  const body = ((await readBody(event)) ?? {}) as Record<string, unknown>
  if (body.op === 'poll') {
    if (typeof body.token !== 'string' || body.token.length > 8192) throw createError({ statusCode: 400, statusMessage: 'A token is required' })
    return pollMedia(userId, body.token, key, event)
  }
  return startMedia(userId, mediaRequest(body), key, event)
})
