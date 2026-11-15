// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  HOME_SCREEN_ICON, HOME_SCREEN_POINTS, HOME_WIDGET_POINTS, countdownText, glanceAccent, homeScreenLayout,
  isGlanceStale, listRows, progressFraction, progressText, sparkPath, updatedLine, type HomeWidgetSize
} from '~/native/glancePreview'
import type { Glance } from '~/native/glanceContract'

const now = Date.UTC(2026, 10, 12, 9)

describe('home widget preview rules', () => {
  it('maps accents as the extension does', () => {
    expect(glanceAccent('blue', false)).toBe('#0A84FF')
    expect(glanceAccent('#123abc', true)).toBe('#123abc')
    expect(glanceAccent(undefined, true)).toBe('#2DD4BF')
    expect(glanceAccent('nope', false)).toBe('#0D9488')
  })

  it('says how old the data is, and when it is stale', () => {
    expect(updatedLine(now - 20_000, now)).toBe('Updated just now')
    expect(updatedLine(now - 3 * 60_000, now)).toBe('Updated 3 min ago')
    expect(updatedLine(now - 5 * 3_600_000, now)).toBe('Updated 5 h ago')
    const g = { v: 1, template: 'metric', value: '1', updatedAt: now - 120_000, staleAfter: 60 } as Glance
    expect(isGlanceStale(g, now)).toBe(true)
    expect(isGlanceStale({ ...g, staleAfter: 600 } as Glance, now)).toBe(false)
  })

  it('formats progress and countdowns', () => {
    expect(progressText(6, 8)).toBe('6/8')
    expect(progressText(2.5, 10)).toBe('2.5/10')
    expect(progressFraction(12, 8)).toBe(1)
    expect(progressFraction(1, 0)).toBe(0)
    expect(countdownText(now + 25 * 86_400_000, now)).toBe('25 d')
    expect(countdownText(now + 192 * 60_000, now)).toBe('3 h 12 min')
    expect(countdownText(now - 1, now)).toBe('Now!')
  })

  it('draws a sparkline top to bottom and keeps the rows that fit', () => {
    expect(sparkPath([1, 3], 10, 10)).toBe('M0.0,10.0 L10.0,0.0')
    expect(sparkPath([1], 10, 10)).toBe('')
    expect(listRows('small')).toBe(4)
    expect(listRows('large')).toBe(5)
  })
})

// The sheet shows the widget on a phone's home screen: a 9:16 screen the widget
// snaps into at its REAL size, among placeholder app icons that never overlap it.
describe('the home screen the preview sits on', () => {
  const sizes: HomeWidgetSize[] = ['small', 'medium', 'large']

  it('is a 9:16 phone', () => {
    expect(HOME_SCREEN_POINTS.w / HOME_SCREEN_POINTS.h).toBeCloseTo(9 / 16)
  })

  it('keeps every size inside the screen, a medium or large one centred', () => {
    for (const size of sizes) {
      const { widget } = homeScreenLayout(size)
      const box = HOME_WIDGET_POINTS[size]
      expect(widget.x).toBeGreaterThan(0)
      expect(widget.x + box.w).toBeLessThan(HOME_SCREEN_POINTS.w)
      expect(widget.y + box.h).toBeLessThan(homeScreenLayout(size).dock.y)
    }
    const medium = homeScreenLayout('medium').widget
    expect(medium.x).toBe(HOME_SCREEN_POINTS.w - medium.x - HOME_WIDGET_POINTS.medium.w)
  })

  it('fills the cells beside the widget and one row under it, never over it', () => {
    expect(homeScreenLayout('small').icons).toHaveLength(8)
    expect(homeScreenLayout('medium').icons).toHaveLength(4)
    expect(homeScreenLayout('large').icons).toHaveLength(4)
    for (const size of sizes) {
      const { widget, icons } = homeScreenLayout(size)
      const box = HOME_WIDGET_POINTS[size]
      for (const icon of icons) {
        const overlaps = icon.x < widget.x + box.w && icon.x + HOME_SCREEN_ICON > widget.x
          && icon.y < widget.y + box.h && icon.y + HOME_SCREEN_ICON > widget.y
        expect(overlaps).toBe(false)
        expect(icon.x + HOME_SCREEN_ICON).toBeLessThanOrEqual(HOME_SCREEN_POINTS.w)
      }
    }
  })

  it('lines a small widget up with the icons beside it, and docks four apps', () => {
    const { widget, icons, dock } = homeScreenLayout('small')
    expect(icons[0]!.y).toBe(widget.y)
    expect(dock.icons).toHaveLength(4)
    expect(dock.y + dock.h).toBeLessThan(HOME_SCREEN_POINTS.h)
    for (const icon of dock.icons) expect(icon.y).toBeGreaterThan(dock.y)
  })
})
