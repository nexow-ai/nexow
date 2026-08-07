// Terminal frames for the streaming AI routes.
//
// A streaming route answers 200 the moment it opens its ReadableStream — before the
// upstream call has produced a single token. From that point on its HTTP status is
// spent: `controller.error()` cannot report anything, it just truncates the body.
// And a truncation with zero bytes written is indistinguishable, at the browser, from
// a perfectly successful empty response.
//
// That is the whole bug this module exists to close. A rate-limited or overloaded
// Anthropic key (the fastest failures there are — a few hundred ms) made the widget
// builder render a blank assistant bubble with no error and no Retry, and made the
// Copilot resolve an empty end_turn. Both surfaces had careful, well-written error
// branches; none of them could ever be reached, because the failure arrived as a
// clean 200 with an empty body.
//
// So the outcome of a stream travels INSIDE it: an `error` frame carrying the mapped
// status/code, or a `done` frame marking a clean finish. The client re-types the
// former (app/codegen/credits.aiErrorFromFrame) and treats the ABSENCE of either —
// a stream that stopped mid-sentence — as a retryable interruption.

import { encodeActivity, type ActivityEvent } from '../../app/codegen/activity'
import { aiErrorFrame } from './aiProviderError'

const encoder = new TextEncoder()

type Controller = ReadableStreamDefaultController<Uint8Array>

/** Enqueue one frame, tolerating an already-closed/cancelled controller (the consumer
 *  went away — there is nobody left to tell). Returns whether it landed. */
function push(controller: Controller, bytes: Uint8Array): boolean {
  try {
    controller.enqueue(bytes)
    return true
  } catch {
    return false
  }
}

/** Close a TEXT stream (widget / link / bot codegen) with its clean-finish marker. */
export function closeAiTextStream(controller: Controller): void {
  push(controller, encoder.encode(encodeActivity({ t: 'done' })))
  controller.close()
}

/**
 * End a TEXT stream with the mapped upstream failure written into the body, then
 * close normally so the frame is actually delivered. Falls back to erroring the
 * stream only when the frame can't be enqueued at all.
 */
export function failAiTextStream(controller: Controller, err: unknown, route: string): void {
  const frame: ActivityEvent = { t: 'error', ...aiErrorFrame(err, route) }
  if (push(controller, encoder.encode(encodeActivity(frame)))) controller.close()
  else controller.error(err instanceof Error ? err : new Error(String(err)))
}

/** The NDJSON (Copilot / Agents) counterpart of failAiTextStream. Its clean-finish
 *  marker is the existing `__final` frame, so only the failure needs a new one. */
export function failAiNdjsonStream(controller: Controller, err: unknown, route: string): void {
  const frame = { type: '__error', ...aiErrorFrame(err, route) }
  if (push(controller, encoder.encode(JSON.stringify(frame) + '\n'))) controller.close()
  else controller.error(err instanceof Error ? err : new Error(String(err)))
}
