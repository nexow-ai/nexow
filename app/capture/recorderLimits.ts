// The bounds a dashboard recording runs inside — resolution, bitrate, duration,
// and the separate, smaller ceiling that Publish has to live under.
//
// WHY DURATION AND "PUBLISHABLE SIZE" ARE NOT THE SAME CAP
// The Community composer uploads to the public `profile-posts` bucket, which has
// no server-side size limit of its own and so inherits the Supabase project
// default (50 MB). It is tempting to make that the recording cap — but 45 MB
// spread over ten minutes is ~600 kbit/s for video AND audio together, which is
// not a watchable 1080p screencast. Wiring it up that way would mean every
// recording silently truncating at roughly two minutes while the UI advertised
// ten.
//
// So the two are separated, because they are answers to different questions:
//   * MAX_RECORDING_MS / MAX_RECORDING_BYTES — when must we stop, so the tab
//     doesn't run out of memory holding chunks. The byte figure is a runaway
//     guard sitting above what the bitrate should produce, not a target.
//   * PUBLISH_MAX_BYTES — can this particular file be uploaded. Checked in the
//     review overlay, where it disables one button and explains why. Save and
//     Share are unaffected: neither goes near the bucket.
//
// RESOLUTION
// The screenshot path documents why getDisplayMedia was dropped once already: an
// "Entire Screen" pick at native resolution OOM-killed Chrome on Ubuntu. Whole
// screens are therefore kept out of the picker (`monitorTypeSurfaces: 'exclude'`)
// unless the user has explicitly chosen the monitor scope — and a monitor surface
// arrives on the 720p rung either way, because Firefox and Safari ignore the hint.
// The compositor canvas is fixed at the chosen rung's size regardless of what the
// source does afterwards.
//
// The rung alone is NOT the whole guard. It bounds the ENCODE; the old OOM was
// capture-side, where a 4K screen allocates 4K frames before anything is encoded.
// So a monitor take also asks for `MONITOR_CAPTURE_MAX` up front, in the
// getDisplayMedia constraints — which Chrome's capturer honours by downscaling at
// the source, unlike a post-hoc `applyConstraints` (see useScreenRecorder's
// header). Belt and braces: request small, then encode smaller.
//
// Pure and DOM-free, so every number here is unit-testable.

export type RecordingRung = '1080p' | '720p'

export interface RecordingProfile {
  width: number
  height: number
  frameRate: number
  /** Video bitrate in bits/s. Screen content compresses well; this is tuned for
   *  legible text on a dashboard rather than for video-grade motion. */
  videoBitsPerSecond: number
}

export const RECORDING_PROFILES: Record<RecordingRung, RecordingProfile> = {
  // ~1.6 Mbit/s → a full ten-minute take lands near 130 MB, which is fine to hold
  // in memory on the desktop browsers that have getDisplayMedia at all.
  '1080p': { width: 1920, height: 1080, frameRate: 30, videoBitsPerSecond: 1_600_000 },
  // The fallback rung: a whole-screen surface on a browser that ignored the
  // picker hint. Larger source, mostly static chrome, half the bitrate.
  '720p': { width: 1280, height: 720, frameRate: 30, videoBitsPerSecond: 900_000 }
}

/**
 * The ceiling a whole-monitor capture is REQUESTED at — capture-side, not encode.
 *
 * 1080p rather than the 720p the monitor rung encodes at: the constraint is a
 * memory bound, and asking the capturer for exactly the encode size would throw
 * away detail the letterboxing then can't recover on a non-16:9 screen. A 4K
 * monitor downscaled here allocates a quarter of the frame memory it otherwise
 * would, which is the entire point.
 */
export const MONITOR_CAPTURE_MAX = { width: 1920, height: 1080 } as const

/** 96k Opus/AAC — speech-grade. 128k would eat an extra ~2 MB per ten minutes
 *  for narration nobody can tell apart. */
export const AUDIO_BITS_PER_SECOND = 96_000

/** Ten minutes. The cap users actually think in, and the one the HUD counts to. */
export const MAX_RECORDING_MS = 10 * 60 * 1000

/**
 * Memory backstop, NOT a quality target: comfortably above what the 1080p rung
 * should produce in ten minutes, so it only ever fires if an encoder ignores the
 * requested bitrate.
 */
export const MAX_RECORDING_BYTES = 200 * 1024 * 1024

/** What the `profile-posts` bucket will take, with headroom under the 50 MB default. */
export const PUBLISH_MAX_BYTES = 45 * 1024 * 1024

/** Warn once the recording passes this share of a cap. */
export const RECORDING_WARN_RATIO = 0.8

export type RecordingLimit = 'duration' | 'size'

/** Which cap (if either) this recording has now hit. Checked on every chunk. */
export function reachedLimit(elapsedMs: number, bytes: number): RecordingLimit | null {
  if (elapsedMs >= MAX_RECORDING_MS) return 'duration'
  if (bytes >= MAX_RECORDING_BYTES) return 'size'
  return null
}

/**
 * Which cap the recording is approaching, for the one-time heads-up. Null once a
 * cap is actually reached — the auto-stop speaks for itself at that point.
 */
export function nearingLimit(elapsedMs: number, bytes: number): RecordingLimit | null {
  if (reachedLimit(elapsedMs, bytes)) return null
  if (elapsedMs >= MAX_RECORDING_MS * RECORDING_WARN_RATIO) return 'duration'
  if (bytes >= MAX_RECORDING_BYTES * RECORDING_WARN_RATIO) return 'size'
  return null
}

/** Can this file go to the Community composer, or only to disk / the share sheet? */
export function canPublishSize(bytes: number): boolean {
  return bytes > 0 && bytes <= PUBLISH_MAX_BYTES
}

/**
 * The rung to record at. A whole-screen surface means the picker hint was
 * unsupported or ignored — exactly the case the old OOM came from — so drop down.
 */
export function profileForSurface(displaySurface?: string): RecordingProfile {
  return displaySurface === 'monitor' ? RECORDING_PROFILES['720p'] : RECORDING_PROFILES['1080p']
}

/**
 * Fit `srcW × srcH` inside the rung's ceiling, preserving aspect, with both edges
 * EVEN. H.264 encoders reject or corrupt odd dimensions, and the canvas is sized
 * once and never resized (a mid-stream resolution change is what breaks recorded
 * files in the first place).
 */
export function encodeSize(
  srcW: number,
  srcH: number,
  profile: RecordingProfile
): { width: number; height: number } {
  const w = srcW > 0 ? srcW : profile.width
  const h = srcH > 0 ? srcH : profile.height
  const scale = Math.min(1, profile.width / w, profile.height / h)
  const even = (n: number) => Math.max(2, Math.floor(n * scale / 2) * 2)
  return { width: even(w), height: even(h) }
}

/** `01:24`, or `1:02:03` once it runs past an hour. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const s = String(total % 60).padStart(2, '0')
  if (total < 3600) return `${String(Math.floor(total / 60)).padStart(2, '0')}:${s}`
  const m = String(Math.floor(total / 60) % 60).padStart(2, '0')
  return `${Math.floor(total / 3600)}:${m}:${s}`
}

/** `12.4 MB` — one decimal below a gigabyte, which is all the HUD has room for. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(0)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}
