// Which container/codec MediaRecorder will actually accept, decided at runtime.
//
// There is no stable answer to hard-code. Firefox records WebM only; Safari
// records MP4; Chromium has shipped both, at different versions, with different
// codec strings. `MediaRecorder.isTypeSupported` is the only honest test, so the
// ladder below is walked on every start and the file extension is derived from
// whichever rung answered — never assumed.
//
// MP4 is tried first deliberately. A WebM recording plays fine in a browser but
// is second-class everywhere the user is likely to take it next: the OS share
// sheet, a phone's gallery, most chat apps. It also carries a well-known defect
// (see below) that MP4 does not.
//
// Pure and DOM-free apart from the `MediaRecorder` probe, which is injected so
// the ladder can be unit-tested without a browser.

/** Ordered best-first. The first supported entry wins. */
export const RECORDER_MIME_LADDER = [
  'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm'
] as const

export type SupportProbe = (mimeType: string) => boolean

function defaultProbe(mimeType: string): boolean {
  return typeof MediaRecorder !== 'undefined'
    && typeof MediaRecorder.isTypeSupported === 'function'
    && MediaRecorder.isTypeSupported(mimeType)
}

/**
 * The best mime this engine can record, or null when it can record none of them
 * (in which case the caller must not start — an unset `mimeType` lets the browser
 * choose a container we then can't name or extension correctly).
 */
export function pickRecorderMime(isSupported: SupportProbe = defaultProbe): string | null {
  for (const mime of RECORDER_MIME_LADDER) {
    try {
      if (isSupported(mime)) return mime
    } catch {
      // A malformed-codec throw is a "no", not a crash.
    }
  }
  return null
}

/** `.mp4` / `.webm`, read off the container half of the mime. */
export function extensionForMime(mimeType: string): string {
  const container = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (container === 'video/mp4') return 'mp4'
  if (container === 'video/webm') return 'webm'
  // Unknown container: keep the subtype rather than inventing one, so the file
  // at least round-trips through whatever produced it.
  return container.split('/')[1] || 'webm'
}

/**
 * True when the output needs the duration workaround. MediaRecorder writes WebM
 * without a Duration element — the file plays, but `video.duration` reads
 * `Infinity` and the scrubber is dead until the reader is forced to seek to the
 * end. MP4 from the same API is written with a proper `mvhd` duration.
 */
export function needsDurationFix(mimeType: string): boolean {
  return extensionForMime(mimeType) === 'webm'
}

/** `nexow-recording-20260807T142530.mp4` — sorts chronologically in a folder. */
export function recordingFileName(mimeType: string, now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, '').replace(/[-:]/g, '')
  return `nexow-recording-${stamp}.${extensionForMime(mimeType)}`
}
