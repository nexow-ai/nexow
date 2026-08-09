// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  clampUiZoom,
  isUiZoom
} from '~/composables/settings/useUiZoom'

describe('clampUiZoom', () => {
  it('snaps to 25% steps and clamps to [50%, 200%]', () => {
    expect(clampUiZoom(1)).toBe(1)
    expect(clampUiZoom(1.1)).toBe(1)
    expect(clampUiZoom(1.2)).toBe(1.25)
    expect(clampUiZoom(0.4)).toBe(UI_ZOOM_MIN)
    expect(clampUiZoom(2.5)).toBe(UI_ZOOM_MAX)
    expect(clampUiZoom(0.75)).toBe(0.75)
    expect(clampUiZoom(1.25)).toBe(1.25)
  })
})

describe('isUiZoom', () => {
  it('accepts finite positive numbers and rejects the rest', () => {
    expect(isUiZoom(1)).toBe(true)
    expect(isUiZoom(1.25)).toBe(true)
    expect(isUiZoom(0)).toBe(false)
    expect(isUiZoom(-1)).toBe(false)
    expect(isUiZoom(Number.NaN)).toBe(false)
    expect(isUiZoom('1')).toBe(false)
    expect(isUiZoom(null)).toBe(false)
  })
})
