// @vitest-environment node
//
// These numbers were originally specified as "1080p30, 10 minutes, 45 MB", which
// is arithmetically impossible: 45 MB spread over 600 seconds is ~600 kbit/s for
// video and audio together, so the size cap would have truncated every recording
// at roughly two minutes while the UI advertised ten.
//
// The fix was to separate the two questions — "when must we stop so the tab
// doesn't run out of memory" and "can this file be uploaded" — and the first test
// below is the one that keeps them from drifting back together. If someone raises
// the bitrate or lowers the byte cap without checking, it fails.
//
// `encodeSize` is here for a different reason: H.264 encoders reject or corrupt
// odd dimensions, and the canvas is sized once and never resized (a mid-stream
// resolution change is what breaks recorded files across players).

import { describe, it, expect } from 'vitest'
import {
  AUDIO_BITS_PER_SECOND,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_MS,
  PUBLISH_MAX_BYTES,
  RECORDING_PROFILES,
  canPublishSize,
  encodeSize,
  formatBytes,
  formatElapsed,
  nearingLimit,
  profileForSurface,
  reachedLimit
} from '~/capture/recorderLimits'

describe('the caps are mutually consistent', () => {
  it('lets a full-length 1080p recording finish without hitting the byte cap', () => {
    const seconds = MAX_RECORDING_MS / 1000
    const bitsPerSecond = RECORDING_PROFILES['1080p'].videoBitsPerSecond + AUDIO_BITS_PER_SECOND
    const expectedBytes = (bitsPerSecond * seconds) / 8
    // The byte cap is a runaway guard, so it must sit ABOVE what the configured
    // bitrate should actually produce over the full duration.
    expect(expectedBytes).toBeLessThan(MAX_RECORDING_BYTES)
  })

  it('keeps the publish ceiling well under the storage bucket default (50 MB)', () => {
    expect(PUBLISH_MAX_BYTES).toBeLessThan(50 * 1024 * 1024)
  })

  it('does not confuse the publish ceiling with the recording cap', () => {
    // The whole point of the split: a recording is allowed to be too big to
    // publish, because Save and Share don't go near the bucket.
    expect(PUBLISH_MAX_BYTES).toBeLessThan(MAX_RECORDING_BYTES)
  })
})

describe('reachedLimit', () => {
  it('is quiet well inside both caps', () => {
    expect(reachedLimit(1000, 1024)).toBeNull()
  })

  it('reports the duration cap at the boundary', () => {
    expect(reachedLimit(MAX_RECORDING_MS, 0)).toBe('duration')
    expect(reachedLimit(MAX_RECORDING_MS - 1, 0)).toBeNull()
  })

  it('reports the size cap at the boundary', () => {
    expect(reachedLimit(0, MAX_RECORDING_BYTES)).toBe('size')
    expect(reachedLimit(0, MAX_RECORDING_BYTES - 1)).toBeNull()
  })
})

describe('nearingLimit', () => {
  it('warns once past 80% of the duration', () => {
    expect(nearingLimit(MAX_RECORDING_MS * 0.79, 0)).toBeNull()
    expect(nearingLimit(MAX_RECORDING_MS * 0.81, 0)).toBe('duration')
  })

  it('warns once past 80% of the size', () => {
    expect(nearingLimit(0, MAX_RECORDING_BYTES * 0.81)).toBe('size')
  })

  it('goes quiet once a cap is actually reached, so the auto-stop speaks alone', () => {
    expect(nearingLimit(MAX_RECORDING_MS, 0)).toBeNull()
    expect(nearingLimit(0, MAX_RECORDING_BYTES)).toBeNull()
  })
})

describe('canPublishSize', () => {
  it('accepts a file inside the bucket ceiling', () => {
    expect(canPublishSize(PUBLISH_MAX_BYTES)).toBe(true)
    expect(canPublishSize(1024)).toBe(true)
  })

  it('rejects an oversized file and an empty one', () => {
    expect(canPublishSize(PUBLISH_MAX_BYTES + 1)).toBe(false)
    expect(canPublishSize(0)).toBe(false)
  })
})

describe('profileForSurface', () => {
  it('drops to 720p for a whole-screen surface — the case the old OOM came from', () => {
    expect(profileForSurface('monitor')).toBe(RECORDING_PROFILES['720p'])
  })

  it('records a tab or window at 1080p', () => {
    expect(profileForSurface('browser')).toBe(RECORDING_PROFILES['1080p'])
    expect(profileForSurface('window')).toBe(RECORDING_PROFILES['1080p'])
    expect(profileForSurface(undefined)).toBe(RECORDING_PROFILES['1080p'])
  })
})

describe('encodeSize', () => {
  const profile = RECORDING_PROFILES['1080p']

  it('always returns even dimensions — odd ones corrupt H.264', () => {
    for (const [w, h] of [[1367, 769], [1001, 999], [333, 777], [1920, 1080]] as const) {
      const size = encodeSize(w, h, profile)
      expect(size.width % 2).toBe(0)
      expect(size.height % 2).toBe(0)
    }
  })

  it('leaves a source inside the ceiling at its own size', () => {
    expect(encodeSize(1280, 720, profile)).toEqual({ width: 1280, height: 720 })
  })

  it('scales a 4K source down inside the ceiling, keeping the aspect ratio', () => {
    const size = encodeSize(3840, 2160, profile)
    expect(size.width).toBeLessThanOrEqual(1920)
    expect(size.height).toBeLessThanOrEqual(1080)
    expect(size.width / size.height).toBeCloseTo(16 / 9, 1)
  })

  it('bounds an ultrawide by its width', () => {
    const size = encodeSize(5120, 1440, profile)
    expect(size.width).toBeLessThanOrEqual(1920)
    expect(size.height).toBeLessThanOrEqual(1080)
  })

  it('falls back to the profile size before the first frame reports dimensions', () => {
    expect(encodeSize(0, 0, profile)).toEqual({ width: 1920, height: 1080 })
  })

  it('never returns a zero edge', () => {
    const size = encodeSize(1, 1, profile)
    expect(size.width).toBeGreaterThanOrEqual(2)
    expect(size.height).toBeGreaterThanOrEqual(2)
  })
})

describe('formatting', () => {
  it('formats elapsed time as mm:ss, and h:mm:ss past an hour', () => {
    expect(formatElapsed(0)).toBe('00:00')
    expect(formatElapsed(84_000)).toBe('01:24')
    expect(formatElapsed(600_000)).toBe('10:00')
    expect(formatElapsed(3_723_000)).toBe('1:02:03')
  })

  it('never renders a negative clock', () => {
    expect(formatElapsed(-5000)).toBe('00:00')
  })

  it('formats bytes at the scale the HUD has room for', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(13_000_000)).toBe('12.4 MB')
  })
})
