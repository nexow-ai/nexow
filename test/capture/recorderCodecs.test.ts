// @vitest-environment node
//
// Which container the recorder ends up writing decides three things the user can
// see: whether the file plays outside a browser, what extension it gets (the
// Community upload derives the stored object's name from it), and whether the
// preview's scrubber works at all.
//
// There is no stable cross-browser answer, so the ladder is walked at runtime.
// These tests pin the ORDER (mp4 first, because a WebM plays fine in a browser and
// badly everywhere the user takes it next) and the fallback behaviour, because a
// silent reorder would ship broken files to only some browsers — the hardest kind
// of regression to notice.

import { describe, it, expect } from 'vitest'
import {
  RECORDER_MIME_LADDER,
  extensionForMime,
  needsDurationFix,
  pickRecorderMime,
  recordingFileName
} from '~/capture/recorderCodecs'

/** A probe that accepts only the listed mimes, like a given engine would. */
function engine(...supported: string[]) {
  return (mime: string) => supported.includes(mime)
}

describe('pickRecorderMime', () => {
  it('prefers mp4 with explicit codecs when everything is available', () => {
    expect(pickRecorderMime(() => true)).toBe(RECORDER_MIME_LADDER[0])
  })

  it('falls back through the ladder in order', () => {
    // Firefox: no mp4 in MediaRecorder at all, vp9 available.
    expect(pickRecorderMime(engine('video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm')))
      .toBe('video/webm;codecs=vp9,opus')
    // An engine with only the bare container.
    expect(pickRecorderMime(engine('video/webm'))).toBe('video/webm')
  })

  it('takes bare video/mp4 over any webm', () => {
    expect(pickRecorderMime(engine('video/mp4', 'video/webm;codecs=vp9,opus'))).toBe('video/mp4')
  })

  it('returns null when nothing is supported, rather than an unset mimeType', () => {
    // Letting the browser pick would leave us unable to name the container or the
    // extension, so the caller must refuse to start instead.
    expect(pickRecorderMime(() => false)).toBeNull()
  })

  it('treats a throwing probe as an unsupported type', () => {
    const probe = (mime: string) => {
      if (mime.includes('codecs')) throw new TypeError('malformed')
      return true
    }
    expect(pickRecorderMime(probe)).toBe('video/mp4')
  })
})

describe('extensionForMime', () => {
  it('reads the container, ignoring the codec parameters', () => {
    expect(extensionForMime('video/mp4;codecs="avc1.42E01E,mp4a.40.2"')).toBe('mp4')
    expect(extensionForMime('video/webm;codecs=vp9,opus')).toBe('webm')
    expect(extensionForMime('video/webm')).toBe('webm')
  })

  it('is case- and whitespace-insensitive', () => {
    expect(extensionForMime('VIDEO/MP4 ; codecs=avc1')).toBe('mp4')
  })

  it('keeps an unknown container’s subtype rather than inventing one', () => {
    expect(extensionForMime('video/x-matroska;codecs=avc1')).toBe('x-matroska')
  })
})

describe('needsDurationFix', () => {
  it('flags webm, which MediaRecorder writes without a Duration element', () => {
    expect(needsDurationFix('video/webm;codecs=vp9,opus')).toBe(true)
  })

  it('does not flag mp4, which carries its duration', () => {
    expect(needsDurationFix('video/mp4;codecs="avc1.42E01E,mp4a.40.2"')).toBe(false)
  })
})

describe('recordingFileName', () => {
  it('stamps a sortable timestamp and the right extension', () => {
    const at = new Date('2026-08-07T14:25:30.123Z')
    expect(recordingFileName('video/mp4', at)).toBe('nexow-recording-20260807T142530.mp4')
    expect(recordingFileName('video/webm;codecs=vp9,opus', at)).toBe('nexow-recording-20260807T142530.webm')
  })

  it('sorts chronologically as plain text', () => {
    const early = recordingFileName('video/mp4', new Date('2026-08-07T09:00:00Z'))
    const late = recordingFileName('video/mp4', new Date('2026-08-07T14:00:00Z'))
    expect([late, early].sort()).toEqual([early, late])
  })

  it('names what was recorded when the caller knows', () => {
    // A widget take says which widget; a dashboard take has nothing more
    // specific to offer and keeps the bare form asserted above.
    const at = new Date('2026-08-07T14:25:30.123Z')
    expect(recordingFileName('video/mp4', at, 'BTC Order Book'))
      .toBe('nexow-btc-order-book-20260807T142530.mp4')
  })

  it('keeps accented titles readable instead of dashing them out', () => {
    const at = new Date('2026-08-07T14:25:30.000Z')
    expect(recordingFileName('video/mp4', at, 'Cotización café'))
      .toBe('nexow-cotizacion-cafe-20260807T142530.mp4')
  })

  it('falls back to the bare name when a title leaves nothing usable', () => {
    // Filenames must never come out as `nexow--20260807T142530.mp4`.
    const at = new Date('2026-08-07T14:25:30.000Z')
    expect(recordingFileName('video/mp4', at, '🎉🎉')).toBe('nexow-recording-20260807T142530.mp4')
    expect(recordingFileName('video/mp4', at, '   ')).toBe('nexow-recording-20260807T142530.mp4')
  })

  it('never lets a long title run away with the file name', () => {
    const at = new Date('2026-08-07T14:25:30.000Z')
    const name = recordingFileName('video/mp4', at, 'a'.repeat(300))
    expect(name.length).toBeLessThan(80)
    expect(name.endsWith('-20260807T142530.mp4')).toBe(true)
  })
})
