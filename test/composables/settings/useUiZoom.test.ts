// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  clampUiZoom,
  isBrowserZoomChord,
  isUiZoom
} from '~/composables/settings/useUiZoom'

describe('clampUiZoom', () => {
  it('snaps to 10% steps and clamps to [50%, 200%]', () => {
    expect(clampUiZoom(1)).toBe(1)
    expect(clampUiZoom(1.04)).toBe(1)
    expect(clampUiZoom(1.05)).toBe(1.1)
    expect(clampUiZoom(0.4)).toBe(UI_ZOOM_MIN)
    expect(clampUiZoom(2.5)).toBe(UI_ZOOM_MAX)
    expect(clampUiZoom(0.75)).toBe(0.8)
    expect(clampUiZoom(1.25)).toBe(1.3)
  })
})

describe('isUiZoom', () => {
  it('accepts finite positive numbers and rejects the rest', () => {
    expect(isUiZoom(1)).toBe(true)
    expect(isUiZoom(1.1)).toBe(true)
    expect(isUiZoom(0)).toBe(false)
    expect(isUiZoom(-1)).toBe(false)
    expect(isUiZoom(Number.NaN)).toBe(false)
    expect(isUiZoom('1')).toBe(false)
    expect(isUiZoom(null)).toBe(false)
  })
})

describe('isBrowserZoomChord', () => {
  function chord(partial: Partial<KeyboardEvent> & Pick<KeyboardEvent, 'key'>): ReturnType<typeof isBrowserZoomChord> {
    return isBrowserZoomChord({
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      code: '',
      ...partial
    } as KeyboardEvent)
  }

  it('maps Ctrl/Cmd ±/0 (and numpad) to zoom actions', () => {
    expect(chord({ key: '=', ctrlKey: true })).toBe('in')
    expect(chord({ key: '+', metaKey: true })).toBe('in')
    expect(chord({ key: '-', ctrlKey: true })).toBe('out')
    expect(chord({ key: '0', metaKey: true })).toBe('reset')
    expect(chord({ key: 'Add', code: 'NumpadAdd', ctrlKey: true })).toBe('in')
    expect(chord({ key: 'Subtract', code: 'NumpadSubtract', ctrlKey: true })).toBe('out')
  })

  it('ignores chords without Ctrl/Cmd or with Alt', () => {
    expect(chord({ key: '=' })).toBeNull()
    expect(chord({ key: '=', ctrlKey: true, altKey: true })).toBeNull()
  })
})
