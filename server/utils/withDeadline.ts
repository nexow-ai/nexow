// A hard deadline around one awaited step.
//
// Written for the bot executor, where every slow thing is a third-party endpoint on
// the public internet and the caller is an unattended Cloudflare cron invocation
// shared by every due bot. A venue that accepts the connection and then never
// answers has no timeout of its own, so without this the whole sweep waited behind
// it until the Worker invocation was cut short — and then NONE of the batch had run.
//
// It abandons rather than cancels: the underlying work keeps going (not every
// provider takes an AbortSignal, and the ones that do own their own requests), we
// simply stop waiting for it. That is safe here because a Worker invocation ends
// when its handler returns, so an abandoned request costs nothing beyond this run.
// It is NOT a substitute for cancellation where the work has side effects that must
// not land late.

/** Reject with `message` if `work` hasn't settled within `ms`. */
export async function withDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
