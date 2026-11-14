// ONE CAPTURE AT A TIME, app-wide.
//
// A capture is html-to-image running inside a widget's own sandbox (or over the host
// DOM, for a screen picture) plus a canvas downscale on the host — genuinely expensive,
// and expensive in the two places that jank hardest (the widget's frame and the main
// thread). The widget-preview backfill fires one per widget that has no stored preview,
// and the screen pictures fire one per edited screen; run concurrently, a screen of a
// dozen widgets used to rasterize a dozen times a couple of seconds after boot.
// Serializing them costs nothing anyone can perceive — a preview is not on any critical
// path — and it is the difference between a stutter and a freeze.
//
// Shared by every background capture (~/composables/widgets/useWidgetThumbnails, the
// screen pictures in ~/composables/library/useScreenPictures) so one never overlaps the
// other. Interactive captures (Download image, the screen-capture tool) don't queue:
// the user is waiting on them.

let chain: Promise<unknown> = Promise.resolve()

/** Run `job` after every capture queued before it. A rejection never wedges the queue. */
export function serializeCapture<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job)
  chain = run.catch(() => {})
  return run
}

/** Drop the queue (account switch, between test cases). */
export function resetCaptureQueue(): void {
  chain = Promise.resolve()
}
