// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  MIN_CLIP, clampTrim, cutStart, formatTime, isSnapped, isTrimmed, planVideoExport, playFrom, posterSize,
  trimOption, videoOutput
} from '~/files/videoTrim'

describe('formatTime', () => {
  it('reads as m:ss, h:mm:ss past an hour', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(62.9)).toBe('1:02')
    expect(formatTime(3723)).toBe('1:02:03')
  })

  it('adds hundredths when precise, rounding carries over', () => {
    expect(formatTime(62.345, true)).toBe('1:02.35')
    expect(formatTime(59.999, true)).toBe('1:00.00')
    expect(formatTime(3600.5, true)).toBe('1:00:00.50')
  })

  it('treats junk as zero', () => {
    expect(formatTime(Number.NaN)).toBe('0:00')
    expect(formatTime(Infinity, true)).toBe('0:00.00')
    expect(formatTime(-3)).toBe('0:00')
  })
})

describe('clampTrim', () => {
  it('keeps the range inside the video', () => {
    expect(clampTrim({ start: -2, end: 99 }, 10)).toEqual({ start: 0, end: 10 })
  })

  it('stops the dragged handle at the other one', () => {
    expect(clampTrim({ start: 9, end: 5 }, 10, 'start')).toEqual({ start: 5 - MIN_CLIP, end: 5 })
    expect(clampTrim({ start: 5, end: 1 }, 10, 'end')).toEqual({ start: 5, end: 5 + MIN_CLIP })
  })

  it('keeps the minimum length at the edges of the video', () => {
    expect(clampTrim({ start: 0.5, end: 0.02 }, 10, 'start')).toEqual({ start: 0, end: MIN_CLIP })
    const r = clampTrim({ start: 9.98, end: 9.99 }, 10, 'end')
    expect(r.end).toBe(10)
    expect(r.start).toBeCloseTo(10 - MIN_CLIP)
  })

  it('swaps a reversed range when no handle is named', () => {
    expect(clampTrim({ start: 8, end: 2 }, 10)).toEqual({ start: 2, end: 8 })
  })

  it('copes with a video shorter than the minimum, or no duration at all', () => {
    expect(clampTrim({ start: 0, end: 0.05 }, 0.05)).toEqual({ start: 0, end: 0.05 })
    expect(clampTrim({ start: 3, end: 4 }, Infinity)).toEqual({ start: 0, end: 0 })
  })
})

describe('trim option', () => {
  it('is undefined for the whole video', () => {
    expect(isTrimmed({ start: 0, end: 10 }, 10)).toBe(false)
    expect(isTrimmed({ start: 0.005, end: 9.995 }, 10)).toBe(false)
    expect(trimOption({ start: 0, end: 10 }, 10)).toBeUndefined()
  })

  it('names only the ends that moved', () => {
    expect(trimOption({ start: 2, end: 10 }, 10)).toEqual({ start: 2 })
    expect(trimOption({ start: 0, end: 7 }, 10)).toEqual({ end: 7 })
    expect(trimOption({ start: 2, end: 7 }, 10)).toEqual({ start: 2, end: 7 })
  })
})

describe('output format', () => {
  it('keeps MP4 and WebM, saves the rest as MP4', () => {
    expect(videoOutput('mp4')).toEqual({ container: 'mp4' })
    expect(videoOutput('webm')).toEqual({ container: 'webm' })
    expect(videoOutput('mov')).toEqual({ container: 'mp4', ext: 'mp4' })
    expect(videoOutput('m4v')).toEqual({ container: 'mp4', ext: 'mp4' })
    expect(videoOutput('ogv')).toEqual({ container: 'mp4', ext: 'mp4' })
  })
})

describe('cut start', () => {
  it('is exact in MP4, whatever the keyframes', () => {
    expect(cutStart(5, 3.2, 'mp4')).toBe(5)
  })

  it('snaps back to the keyframe in WebM', () => {
    expect(cutStart(5, 3.2, 'webm')).toBe(3.2)
    expect(isSnapped(5, 3.2)).toBe(true)
  })

  it('is exact when the in point is a keyframe, or none was found', () => {
    expect(cutStart(5, 5, 'webm')).toBe(5)
    expect(cutStart(5, null, 'webm')).toBe(5)
    expect(isSnapped(5, 5)).toBe(false)
    expect(isSnapped(5, 4.995)).toBe(false)
  })
})

describe('export plan', () => {
  it('converts only for a cut or a mute', () => {
    expect(planVideoExport({ trimmed: false, muted: false, poster: false })).toBe('none')
    expect(planVideoExport({ trimmed: false, muted: false, poster: true })).toBe('poster-only')
    expect(planVideoExport({ trimmed: true, muted: false, poster: true })).toBe('convert')
    expect(planVideoExport({ trimmed: false, muted: true, poster: false })).toBe('convert')
  })
})

describe('poster and playback', () => {
  it('caps the poster on its long side, keeping the shape', () => {
    expect(posterSize(3840, 2160)).toEqual({ w: 1920, h: 1080 })
    expect(posterSize(1080, 1920)).toEqual({ w: 1080, h: 1920 })
    expect(posterSize(640, 360)).toEqual({ w: 640, h: 360 })
    expect(posterSize(0, 0)).toEqual({ w: 1, h: 1 })
  })

  it('plays from the playhead inside the clip, from the in point otherwise', () => {
    const r = { start: 2, end: 8 }
    expect(playFrom(4, r)).toBe(4)
    expect(playFrom(1, r)).toBe(2)
    expect(playFrom(8, r)).toBe(2)
    expect(playFrom(7.98, r)).toBe(2)
  })
})
