// The video editor's pure decisions: the trim range, how times read, what container a
// save writes and whether it has to touch the video at all. The component drives
// mediabunny with these; nothing here imports it.

export interface TrimRange { start: number; end: number }
export type VideoContainer = 'mp4' | 'webm'

/** The shortest clip a trim may leave, in seconds. */
export const MIN_CLIP = 0.1
/** Closer than this to an end counts as not trimmed (a handle nudged back to the edge). */
const EDGE = 0.01

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

/** `m:ss` (or `h:mm:ss`), with hundredths when `precise` — the trim readouts need them,
 *  the playhead under a scrubbing finger doesn't. */
export function formatTime(seconds: number, precise = false): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  const cs = precise ? Math.round(total * 100) : Math.floor(total) * 100
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const ss = String(s).padStart(2, '0')
  const base = h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
  return precise ? `${base}.${String(cs % 100).padStart(2, '0')}` : base
}

/** Keep a trim inside the video and at least MIN_CLIP long. The handle being dragged
 *  (`moved`) stops at the other one instead of pushing it. */
export function clampTrim(r: TrimRange, duration: number, moved?: 'start' | 'end', min = MIN_CLIP): TrimRange {
  const d = Number.isFinite(duration) && duration > 0 ? duration : 0
  const gap = Math.min(min, d)
  let start = r.start
  let end = r.end
  if (moved === 'start') start = Math.min(start, end - gap)
  else if (moved === 'end') end = Math.max(end, start + gap)
  else if (start > end) [start, end] = [end, start]
  start = clamp(start, 0, d)
  end = clamp(end, 0, d)
  if (end - start < gap) {
    end = Math.min(d, start + gap)
    start = Math.max(0, end - gap)
  }
  return { start, end }
}

export function isTrimmed(r: TrimRange, duration: number): boolean {
  return r.start > EDGE || r.end < duration - EDGE
}

/** The Conversion `trim` option: only the ends that moved, or undefined for none. */
export function trimOption(r: TrimRange, duration: number): { start?: number; end?: number } | undefined {
  if (!isTrimmed(r, duration)) return undefined
  const out: { start?: number; end?: number } = {}
  if (r.start > EDGE) out.start = r.start
  if (r.end < duration - EDGE) out.end = r.end
  return out
}

/** What a save writes. MP4 and WebM stay as they are; a .mov, .m4v or .ogv that is cut or
 *  muted is saved as MP4, the container browsers support most widely (its codecs are
 *  copied as they are). */
export function videoOutput(ext: string): { container: VideoContainer; ext?: string } {
  if (ext === 'webm') return { container: 'webm' }
  if (ext === 'mp4') return { container: 'mp4' }
  return { container: 'mp4', ext: 'mp4' }
}

/** Where a cut really starts when the video is copied rather than re-encoded. MP4 keeps
 *  the frames before the in point and hides them with an edit list, so its cut is exact.
 *  WebM has no edit list, so the copy starts at the keyframe at or before the in point —
 *  and we hand that keyframe to the conversion as the start, so the audio starts there
 *  too instead of mediabunny shifting the video alone. */
export function cutStart(start: number, keyframe: number | null, container: VideoContainer): number {
  if (container !== 'webm' || keyframe === null || !(keyframe < start)) return start
  return Math.max(0, keyframe)
}

/** Whether the cut moved far enough from the in point to say so. */
export function isSnapped(start: number, cut: number): boolean {
  return start - cut > EDGE
}

export type VideoExportPlan = 'none' | 'poster-only' | 'convert'

/** A new poster alone never re-encodes: the original bytes are stored again with it. */
export function planVideoExport(s: { trimmed: boolean; muted: boolean; poster: boolean }): VideoExportPlan {
  if (s.trimmed || s.muted) return 'convert'
  return s.poster ? 'poster-only' : 'none'
}

/** A poster frame's size: the video's own, capped on its long side (a 4K still is a
 *  megabyte of JPEG that only ever shows as a thumbnail or a first frame). */
export function posterSize(w: number, h: number, max = 1920): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h, 1))
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}

/** Where Play starts while trimming: from the playhead when it is inside the clip, from the
 *  in point otherwise (including when it is parked on the out point). */
export function playFrom(current: number, r: TrimRange): number {
  return current < r.start || current >= r.end - 0.05 ? r.start : current
}
