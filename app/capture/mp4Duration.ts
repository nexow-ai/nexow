// Teach a recorded MP4 how long it is.
//
// THE DEFECT
// MediaRecorder cannot write a duration it does not know yet, so Chrome (and
// Safari) emit a FRAGMENTED MP4: an `ftyp` + `moov` header up front, then one
// `moof`/`mdat` pair per fragment. The header is written before the first frame
// is encoded, and it never goes back to correct itself — `mvhd.duration` stays
// 0 and `tkhd`/`mdhd.duration` describe only the FIRST fragment. A ten-minute
// take therefore ships a header that says roughly three seconds.
//
// Readers split into two camps. Chrome's own demuxer and ffmpeg scan every
// `moof` and recover the real timeline, which is why the review overlay looks
// fine. GStreamer (GNOME Videos, and most Linux players), QuickTime, phone
// galleries and streaming players that only fetch the head of the file trust
// the header — so a two-minute recording plays for three seconds and stops.
// Measured on a 130s take: ffprobe says 130.02s, gst-discoverer says 3.34s.
//
// THE REPAIR
// Everything needed to write the truth is already in the file: each fragment
// carries its own start time (`tfdt`) and its samples' durations (`trun`, or
// the `tfhd`/`trex` defaults). Sum them, and patch the four header fields that
// were left at zero. Every write is the same width as the field it replaces, so
// the file is edited IN PLACE — no boxes move, no offsets shift, and a file we
// fail to understand is returned untouched rather than half-rewritten.
//
// This does NOT make the file non-fragmented, and it doesn't need to: a
// fragmented MP4 with an honest header is what every "faststart" streaming
// pipeline produces on purpose.
//
// WebM has the same class of defect (no Duration element at all) and is NOT
// repaired here — there is no zeroed field to overwrite, so fixing it means
// inserting bytes and rewriting the Segment's unknown-length header. WebM is
// also the fallback rung nothing prefers; see recorderCodecs. The review
// overlay's `needsDurationFix` seek nudge remains that path's only mitigation.
//
// Pure and DOM-free apart from the Blob wrapper at the bottom, so the box
// arithmetic is unit-testable without a browser.

/** Box types we descend into rather than read. */
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'mvex', 'moof', 'traf'])

interface Box {
  type: string
  /** Offset of the box header (the size field). */
  start: number
  /** Offset one past the last byte of the box. */
  end: number
  /** Offset of the first byte of the box body (version/flags for full boxes). */
  body: number
}

/** Walk the boxes directly inside `[start, end)`. Stops on the first malformed
 *  header rather than guessing — a truncated tail must not corrupt the parse. */
function* boxes(view: DataView, start: number, end: number): Generator<Box> {
  let off = start
  while (off + 8 <= end) {
    let size = view.getUint32(off)
    let body = off + 8
    if (size === 1) {
      // 64-bit `largesize` follows the type; only ever seen on huge `mdat`s.
      if (off + 16 > end) return
      size = Number(view.getBigUint64(off + 8))
      body = off + 16
    } else if (size === 0) {
      // "Extends to end of file" — legal, and the last box by definition.
      size = end - off
    }
    if (size < 8 || off + size > end) return
    const type = String.fromCharCode(
      view.getUint8(off + 4), view.getUint8(off + 5), view.getUint8(off + 6), view.getUint8(off + 7)
    )
    yield { type, start: off, end: off + size, body }
    off += size
  }
}

/** Depth-first search for every box of `type` under `[start, end)`. */
function findAll(view: DataView, start: number, end: number, type: string, out: Box[] = []): Box[] {
  for (const box of boxes(view, start, end)) {
    if (box.type === type) out.push(box)
    else if (CONTAINERS.has(box.type)) findAll(view, box.body, box.end, type, out)
  }
  return out
}

/** The immediate children of `parent` with this type. */
function children(view: DataView, parent: Box, type: string): Box[] {
  const out: Box[] = []
  for (const box of boxes(view, parent.body, parent.end)) {
    if (box.type === type) out.push(box)
  }
  return out
}

/** Read a 32- or 64-bit unsigned field, chosen by the full box's version byte. */
function readWide(view: DataView, offset: number, wide: boolean): number {
  return wide ? Number(view.getBigUint64(offset)) : view.getUint32(offset)
}

/** Write one, at the same width — the whole reason this can edit in place. */
function writeWide(view: DataView, offset: number, wide: boolean, value: number) {
  if (wide) view.setBigUint64(offset, BigInt(Math.max(0, Math.round(value))))
  // A v0 field cannot hold more than ~49 days at a 1kHz timescale, and the
  // recorder caps takes at ten minutes, so saturating here is unreachable in
  // practice — but a wrapped duration would be worse than the zero we started
  // with.
  else view.setUint32(offset, Math.min(0xFFFFFFFF, Math.max(0, Math.round(value))))
}

interface TrackTiming {
  /** Media timescale, from `mdhd`. */
  timescale: number
  /** Longest end time seen across the fragments, in that timescale. */
  duration: number
}

/**
 * How long each track runs, measured from the fragments themselves.
 *
 * `tfdt` gives a fragment's start on the media timeline, so the track's length
 * is the largest `tfdt + (samples in that fragment)`. Sample durations come
 * from whichever of the three levels the muxer chose to write them at: the
 * `trun` itself, the `tfhd` default for that fragment, or the `trex` default
 * for the whole movie.
 */
function measureFragments(view: DataView, fileEnd: number, trexDefaults: Map<number, number>): Map<number, number> {
  const ends = new Map<number, number>()

  for (const moof of findAll(view, 0, fileEnd, 'moof')) {
    for (const traf of children(view, moof, 'traf')) {
      const tfhd = children(view, traf, 'tfhd')[0]
      if (!tfhd) continue

      const tfhdFlags = view.getUint32(tfhd.body) & 0x00FFFFFF
      const trackId = view.getUint32(tfhd.body + 4)
      let cursor = tfhd.body + 8
      if (tfhdFlags & 0x000001) cursor += 8 // base_data_offset
      if (tfhdFlags & 0x000002) cursor += 4 // sample_description_index
      const tfhdDefaultDuration = (tfhdFlags & 0x000008) ? view.getUint32(cursor) : null

      const tfdt = children(view, traf, 'tfdt')[0]
      // Without a `tfdt` there is no anchor for this fragment. Falling back to
      // the previous end would silently paper over a muxer we don't understand,
      // so treat the whole file as unrepairable instead.
      if (!tfdt) return new Map()
      const baseTime = readWide(view, tfdt.body + 4, view.getUint8(tfdt.body) === 1)

      const fallback = tfhdDefaultDuration ?? trexDefaults.get(trackId) ?? 0
      let fragmentDuration = 0
      for (const trun of children(view, traf, 'trun')) {
        const flags = view.getUint32(trun.body) & 0x00FFFFFF
        const sampleCount = view.getUint32(trun.body + 4)
        let p = trun.body + 8
        if (flags & 0x000001) p += 4 // data_offset
        if (flags & 0x000004) p += 4 // first_sample_flags
        const perSample =
          ((flags & 0x000100) ? 4 : 0) + ((flags & 0x000200) ? 4 : 0)
          + ((flags & 0x000400) ? 4 : 0) + ((flags & 0x000800) ? 4 : 0)

        if (flags & 0x000100) {
          for (let i = 0; i < sampleCount; i++) {
            const at = p + i * perSample
            if (at + 4 > trun.end) return new Map()
            fragmentDuration += view.getUint32(at)
          }
        } else {
          fragmentDuration += sampleCount * fallback
        }
      }

      const end = baseTime + fragmentDuration
      ends.set(trackId, Math.max(ends.get(trackId) ?? 0, end))
    }
  }

  return ends
}

/**
 * Rewrite `buffer`'s duration fields from its fragments. Mutates in place and
 * reports whether anything changed.
 *
 * Returns false — leaving the bytes untouched — for a file that is not a
 * fragmented MP4, that we cannot parse, or that already carries an honest
 * duration. Callers can therefore always ship the buffer they passed in.
 */
export function patchMp4Duration(buffer: ArrayBuffer): boolean {
  const view = new DataView(buffer)
  const fileEnd = buffer.byteLength
  if (fileEnd < 16) return false

  let moov: Box | null = null
  let sawFragment = false
  try {
    for (const box of boxes(view, 0, fileEnd)) {
      if (box.type === 'moov' && !moov) moov = box
      if (box.type === 'moof') { sawFragment = true; break }
    }
  } catch {
    return false
  }
  // A progressive MP4 already has a real duration; nothing here applies.
  if (!moov || !sawFragment) return false

  try {
    // `trex` carries the movie-wide default sample duration each fragment may
    // lean on, so it has to be read before the fragments are measured.
    const trexDefaults = new Map<number, number>()
    for (const trex of findAll(view, moov.body, moov.end, 'trex')) {
      trexDefaults.set(view.getUint32(trex.body + 4), view.getUint32(trex.body + 12))
    }

    const ends = measureFragments(view, fileEnd, trexDefaults)
    if (!ends.size) return false

    const mvhd = children(view, moov, 'mvhd')[0]
    if (!mvhd) return false
    const mvhdWide = view.getUint8(mvhd.body) === 1
    const movieTimescale = view.getUint32(mvhd.body + (mvhdWide ? 20 : 12))
    if (!movieTimescale) return false

    // Collect first, write second: a track we cannot read must not leave the
    // file half-patched, with a movie duration that outruns its own tracks.
    const patches: Array<() => void> = []
    const timings: TrackTiming[] = []

    for (const trak of children(view, moov, 'trak')) {
      const tkhd = children(view, trak, 'tkhd')[0]
      const mdia = children(view, trak, 'mdia')[0]
      const mdhd = mdia ? children(view, mdia, 'mdhd')[0] : undefined
      if (!tkhd || !mdhd) return false

      const tkhdWide = view.getUint8(tkhd.body) === 1
      const trackId = view.getUint32(tkhd.body + (tkhdWide ? 20 : 12))
      const mdhdWide = view.getUint8(mdhd.body) === 1
      const timescale = view.getUint32(mdhd.body + (mdhdWide ? 20 : 12))
      const mediaDuration = ends.get(trackId)
      if (!timescale || mediaDuration == null) return false

      const movieDuration = mediaDuration / timescale * movieTimescale
      timings.push({ timescale, duration: mediaDuration })
      patches.push(() => {
        writeWide(view, mdhd.body + (mdhdWide ? 24 : 16), mdhdWide, mediaDuration)
        writeWide(view, tkhd.body + (tkhdWide ? 28 : 20), tkhdWide, movieDuration)
      })
    }
    if (!patches.length) return false

    // The movie is as long as its longest track — the same rule a demuxer
    // applies when it scans the fragments itself.
    const movieDuration = Math.max(
      ...timings.map(t => t.duration / t.timescale * movieTimescale)
    )
    if (!Number.isFinite(movieDuration) || movieDuration <= 0) return false

    // Already honest (a future Chrome, or a file we have patched once). Bail
    // rather than churn the bytes, so this is idempotent.
    const existing = readWide(view, mvhd.body + (mvhdWide ? 24 : 16), mvhdWide)
    if (existing >= Math.floor(movieDuration)) return false

    patches.forEach(apply => apply())
    writeWide(view, mvhd.body + (mvhdWide ? 24 : 16), mvhdWide, movieDuration)

    // `mehd` is the fragmented container's own declared total. Optional, and
    // Chrome omits it — but a reader that finds one believes it over `mvhd`.
    for (const mehd of findAll(view, moov.body, moov.end, 'mehd')) {
      writeWide(view, mehd.body + 4, view.getUint8(mehd.body) === 1, movieDuration)
    }

    return true
  } catch {
    // Any surprise in the box layout: leave the recording exactly as it was.
    return false
  }
}

/**
 * The recording-facing wrapper: hand it the finished Blob, get back one whose
 * header states its real length.
 *
 * Returns the ORIGINAL blob whenever the repair doesn't apply — a non-MP4
 * container, an unreadable layout, or a file that was already correct — so a
 * caller never has to decide whether the fix worked.
 */
export async function withRepairedDuration(blob: Blob): Promise<Blob> {
  if (!/^video\/mp4/i.test(blob.type)) return blob
  try {
    const buffer = await blob.arrayBuffer()
    if (!patchMp4Duration(buffer)) return blob
    return new Blob([buffer], { type: blob.type })
  } catch {
    // Out of memory on a very large take is the realistic failure, and a
    // playable file with a wrong duration beats no file at all.
    return blob
  }
}
