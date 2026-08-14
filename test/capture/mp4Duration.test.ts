// @vitest-environment node
//
// A recording that plays for three seconds is indistinguishable, to the person
// who made it, from a recording that was never captured — and that is exactly
// what MediaRecorder's MP4 header claims about every take: `mvhd.duration` is
// left at 0 and `tkhd`/`mdhd.duration` describe only the first fragment.
//
// Chrome and ffmpeg hide the problem by scanning every `moof`, so the review
// overlay looks right and the defect only surfaces once the file leaves the
// browser. Measured on a real 130s take: ffprobe 130.02s, gst-discoverer 3.34s;
// after `patchMp4Duration`, gst-discoverer 2:10.024 exactly.
//
// These tests build fragmented MP4s byte by byte rather than checking a fixture
// in, because the point is the box ARITHMETIC — where each duration field sits
// for a v0 vs v1 box, and which of the three levels a sample duration comes
// from. A fixture would pin one muxer's choices and quietly stop covering the
// others.

import { describe, it, expect } from 'vitest'
import { patchMp4Duration } from '~/capture/mp4Duration'

// ---------------------------------------------------------------------------
// A minimal fragmented-MP4 writer, shaped like what Chrome emits.
// ---------------------------------------------------------------------------

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(...parts)
  const out = new Uint8Array(8 + body.length)
  new DataView(out.buffer).setUint32(0, out.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(body, 8)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

function u32(...values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4)
  const view = new DataView(out.buffer)
  values.forEach((v, i) => view.setUint32(i * 4, v))
  return out
}

function u64(value: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(value))
  return out
}

/** version byte + 24-bit flags, the head of every "full box". */
function full(version: number, flags = 0): Uint8Array {
  return new Uint8Array([version, (flags >> 16) & 0xFF, (flags >> 8) & 0xFF, flags & 0xFF])
}

interface TrackSpec {
  id: number
  timescale: number
  /** Written into tkhd/mdhd as the muxer left it — the first fragment's length. */
  staleDuration: number
  wide?: boolean
}

function mvhd(timescale: number, duration: number, wide = false) {
  return wide
    ? box('mvhd', full(1), u64(0), u64(0), u32(timescale), u64(duration))
    : box('mvhd', full(0), u32(0, 0, timescale, duration))
}

function trak(spec: TrackSpec) {
  const wide = !!spec.wide
  const tkhd = wide
    ? box('tkhd', full(1), u64(0), u64(0), u32(spec.id), u32(0), u64(spec.staleDuration))
    : box('tkhd', full(0), u32(0, 0, spec.id, 0, spec.staleDuration))
  const mdhd = wide
    ? box('mdhd', full(1), u64(0), u64(0), u32(spec.timescale), u64(spec.staleDuration))
    : box('mdhd', full(0), u32(0, 0, spec.timescale, spec.staleDuration))
  return box('trak', tkhd, box('mdia', mdhd, box('minf', box('stbl'))))
}

function mvex(specs: TrackSpec[], defaultSampleDuration = 0, withMehd = false) {
  const trexes = specs.map(s =>
    box('trex', full(0), u32(s.id, 1, defaultSampleDuration, 0, 0)))
  return box('mvex', ...(withMehd ? [box('mehd', full(0), u32(0))] : []), ...trexes)
}

interface FragmentSpec {
  trackId: number
  baseTime: number
  /** Explicit per-sample durations, written into the trun. */
  sampleDurations?: number[]
  /** Sample count leaning on a tfhd/trex default instead. */
  sampleCount?: number
  tfhdDefaultDuration?: number
  wideTfdt?: boolean
}

function moof(fragments: FragmentSpec[]) {
  const trafs = fragments.map((f) => {
    const hasTfhdDefault = f.tfhdDefaultDuration != null
    const tfhd = box('tfhd', full(0, hasTfhdDefault ? 0x000008 : 0),
      u32(f.trackId), ...(hasTfhdDefault ? [u32(f.tfhdDefaultDuration!)] : []))
    const tfdt = f.wideTfdt
      ? box('tfdt', full(1), u64(f.baseTime))
      : box('tfdt', full(0), u32(f.baseTime))
    // 0x000001 data_offset, 0x000100 sample_duration present.
    const trun = f.sampleDurations
      ? box('trun', full(0, 0x000001 | 0x000100),
          u32(f.sampleDurations.length), u32(0), u32(...f.sampleDurations))
      : box('trun', full(0, 0x000001), u32(f.sampleCount ?? 0), u32(0))
    return box('traf', tfhd, tfdt, trun)
  })
  return box('moof', box('mfhd', full(0), u32(1)), ...trafs)
}

function file(parts: Uint8Array[]): ArrayBuffer {
  const bytes = concat(box('ftyp', new TextEncoder().encode('iso6')), ...parts)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

// Read a duration back out, by locating the box type and trusting the layout the
// writer above produced. Deliberately independent of the module under test.
function readDuration(buffer: ArrayBuffer, type: 'mvhd' | 'tkhd' | 'mdhd', occurrence = 0): number {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const needle = new TextEncoder().encode(type)
  let seen = -1
  for (let i = 0; i + 8 < bytes.length; i++) {
    if (bytes[i] !== needle[0] || bytes[i + 1] !== needle[1]
      || bytes[i + 2] !== needle[2] || bytes[i + 3] !== needle[3]) continue
    seen++
    if (seen !== occurrence) continue
    const body = i + 4
    const wide = view.getUint8(body) === 1
    const offsets = { mvhd: wide ? 24 : 16, tkhd: wide ? 28 : 20, mdhd: wide ? 24 : 16 }
    const at = body + offsets[type]
    return wide ? Number(view.getBigUint64(at)) : view.getUint32(at)
  }
  return -1
}

// ---------------------------------------------------------------------------

const VIDEO: TrackSpec = { id: 1, timescale: 30_000, staleDuration: 3345 }

describe('patchMp4Duration', () => {
  it('replaces a first-fragment duration with the whole timeline', () => {
    // Three fragments of 100 samples at 1/30s: 10 seconds of video whose header
    // claims the 3.345s Chrome measured before it stopped updating.
    const buffer = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO])),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: Array(100).fill(1000) }]),
      box('mdat'),
      moof([{ trackId: 1, baseTime: 100_000, sampleDurations: Array(100).fill(1000) }]),
      box('mdat'),
      moof([{ trackId: 1, baseTime: 200_000, sampleDurations: Array(100).fill(1000) }]),
      box('mdat')
    ])

    expect(patchMp4Duration(buffer)).toBe(true)
    // 300_000 / 30_000 = 10s. mvhd/tkhd are in the movie timescale (1000).
    expect(readDuration(buffer, 'mdhd')).toBe(300_000)
    expect(readDuration(buffer, 'tkhd')).toBe(10_000)
    expect(readDuration(buffer, 'mvhd')).toBe(10_000)
  })

  it('never changes the file length — the repair is in place', () => {
    const before = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO])),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: Array(50).fill(1000) }]),
      box('mdat')
    ])
    const size = before.byteLength
    expect(patchMp4Duration(before)).toBe(true)
    expect(before.byteLength).toBe(size)
  })

  it('takes the longest track as the movie duration', () => {
    // Audio usually runs a little past the last video frame, or a little short.
    const audio: TrackSpec = { id: 2, timescale: 48_000, staleDuration: 3322 }
    const buffer = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), trak(audio), mvex([VIDEO, audio])),
      moof([
        { trackId: 1, baseTime: 0, sampleDurations: Array(60).fill(1000) },      // 2s
        { trackId: 2, baseTime: 0, sampleDurations: Array(100).fill(960) }       // 2s
      ]),
      box('mdat'),
      moof([
        { trackId: 1, baseTime: 60_000, sampleDurations: Array(60).fill(1000) }, // → 4s
        { trackId: 2, baseTime: 96_000, sampleDurations: Array(150).fill(960) }  // → 5s
      ]),
      box('mdat')
    ])

    expect(patchMp4Duration(buffer)).toBe(true)
    expect(readDuration(buffer, 'tkhd', 0)).toBe(4000)
    expect(readDuration(buffer, 'tkhd', 1)).toBe(5000)
    expect(readDuration(buffer, 'mvhd')).toBe(5000)
  })

  it('falls back to the tfhd and trex sample defaults', () => {
    // A muxer that writes durations once per fragment, or once for the movie,
    // instead of once per sample. Both are legal and both appear in the wild.
    const trexDefault = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO], 1000)),
      moof([{ trackId: 1, baseTime: 0, sampleCount: 90 }]),
      box('mdat')
    ])
    expect(patchMp4Duration(trexDefault)).toBe(true)
    expect(readDuration(trexDefault, 'mvhd')).toBe(3000)

    const tfhdDefault = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO])),
      moof([{ trackId: 1, baseTime: 0, sampleCount: 60, tfhdDefaultDuration: 1500 }]),
      box('mdat')
    ])
    expect(patchMp4Duration(tfhdDefault)).toBe(true)
    // 60 × 1500 / 30_000 = 3s
    expect(readDuration(tfhdDefault, 'mvhd')).toBe(3000)
  })

  it('handles 64-bit header and tfdt fields', () => {
    const wideTrack: TrackSpec = { ...VIDEO, wide: true }
    const buffer = file([
      box('moov', mvhd(1000, 0, true), trak(wideTrack), mvex([wideTrack])),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: Array(30).fill(1000), wideTfdt: true }]),
      box('mdat'),
      moof([{ trackId: 1, baseTime: 30_000, sampleDurations: Array(30).fill(1000), wideTfdt: true }]),
      box('mdat')
    ])

    expect(patchMp4Duration(buffer)).toBe(true)
    expect(readDuration(buffer, 'mdhd')).toBe(60_000)
    expect(readDuration(buffer, 'mvhd')).toBe(2000)
  })

  it('updates mehd, which a reader believes over mvhd', () => {
    const buffer = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO], 0, true)),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: Array(150).fill(1000) }]),
      box('mdat')
    ])
    expect(patchMp4Duration(buffer)).toBe(true)

    const bytes = new Uint8Array(buffer)
    const view = new DataView(buffer)
    const needle = new TextEncoder().encode('mehd')
    let at = -1
    for (let i = 0; i + 12 < bytes.length; i++) {
      if (bytes[i] === needle[0] && bytes[i + 1] === needle[1]
        && bytes[i + 2] === needle[2] && bytes[i + 3] === needle[3]) { at = i + 4; break }
    }
    expect(at).toBeGreaterThan(0)
    expect(view.getUint32(at + 4)).toBe(5000)
  })

  it('is idempotent, so re-saving a repaired file changes nothing', () => {
    const buffer = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO])),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: Array(300).fill(1000) }]),
      box('mdat')
    ])
    expect(patchMp4Duration(buffer)).toBe(true)
    const after = readDuration(buffer, 'mvhd')
    expect(patchMp4Duration(buffer)).toBe(false)
    expect(readDuration(buffer, 'mvhd')).toBe(after)
  })

  it('leaves a progressive mp4 alone', () => {
    // No fragments: the moov already holds a real duration and there is nothing
    // to recover. Touching it could only make the file worse.
    const buffer = file([box('moov', mvhd(1000, 42_000), trak(VIDEO)), box('mdat')])
    expect(patchMp4Duration(buffer)).toBe(false)
    expect(readDuration(buffer, 'mvhd')).toBe(42_000)
  })

  it('refuses anything it cannot fully parse rather than half-patching', () => {
    expect(patchMp4Duration(new ArrayBuffer(0))).toBe(false)
    expect(patchMp4Duration(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer as ArrayBuffer)).toBe(false)

    // A fragment with no tfdt has no anchor on the media timeline.
    const anchorless = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO])),
      box('moof', box('mfhd', full(0), u32(1)),
        box('traf', box('tfhd', full(0), u32(1)), box('trun', full(0, 0x000001), u32(30), u32(0)))),
      box('mdat')
    ])
    expect(patchMp4Duration(anchorless)).toBe(false)
    expect(readDuration(anchorless, 'mvhd')).toBe(0)

    // A moov whose trak has no mdhd: the media timescale is unknowable, so the
    // movie-timescale conversion would be a guess.
    const timescaleless = file([
      box('moov', mvhd(1000, 0), box('trak', box('tkhd', full(0), u32(0, 0, 1, 0, 3345))), mvex([VIDEO])),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: [1000] }]),
      box('mdat')
    ])
    expect(patchMp4Duration(timescaleless)).toBe(false)
  })

  it('survives a truncated tail — a take cut short by a crash', () => {
    const whole = file([
      box('moov', mvhd(1000, 0), trak(VIDEO), mvex([VIDEO])),
      moof([{ trackId: 1, baseTime: 0, sampleDurations: Array(30).fill(1000) }]),
      box('mdat')
    ])
    const cut = whole.slice(0, whole.byteLength - 3)
    // The last box no longer fits, so the walk stops there. Either outcome is
    // acceptable; crashing is not.
    expect(() => patchMp4Duration(cut)).not.toThrow()
  })
})
