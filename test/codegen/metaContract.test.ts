// The widget category vocabulary: every surface files a widget under one of the
// catalogue's eleven slugs. Legacy slugs (starter templates, seeded listings) fold
// onto the nearest one; anything else is 'other'.
import { describe, expect, it } from 'vitest'
import {
  WIDGET_CATEGORIES,
  WIDGET_CATEGORY_ALIASES,
  isWidgetCategory,
  normalizeWidgetCategory,
  sanitizeWidgetMeta
} from '~/codegen/metaContract'

describe('normalizeWidgetCategory', () => {
  it('keeps catalogue slugs, case- and space-insensitively', () => {
    for (const slug of WIDGET_CATEGORIES) expect(normalizeWidgetCategory(slug)).toBe(slug)
    expect(normalizeWidgetCategory('  Markets ')).toBe('markets')
  })

  it('folds legacy slugs onto catalogue slugs', () => {
    expect(normalizeWidgetCategory('games')).toBe('fun')
    expect(normalizeWidgetCategory('weather-world')).toBe('data')
    expect(normalizeWidgetCategory('money')).toBe('markets')
    expect(normalizeWidgetCategory('tools')).toBe('utilities')
    for (const target of Object.values(WIDGET_CATEGORY_ALIASES)) expect(isWidgetCategory(target)).toBe(true)
  })

  it('files anything unknown, empty or not a string under other', () => {
    expect(normalizeWidgetCategory('nonsense')).toBe('other')
    expect(normalizeWidgetCategory('')).toBe('other')
    expect(normalizeWidgetCategory(undefined)).toBe('other')
    expect(normalizeWidgetCategory(42)).toBe('other')
  })
})

describe('sanitizeWidgetMeta', () => {
  it('folds the model\'s category through the same vocabulary', () => {
    expect(sanitizeWidgetMeta('{"description":"d","category":"games","tags":["x"]}')?.category).toBe('fun')
    expect(sanitizeWidgetMeta('{"description":"d","category":"whatever","tags":[]}')?.category).toBe('other')
  })
})
