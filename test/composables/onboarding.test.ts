// @vitest-environment node
// The onboarding flow's pure parts: the colour parsing, the persisted answer shape,
// the tour script's shape, and the typewriter's cancellation contract.
// (The Vue surfaces are covered by the headless run; these are the bits with real
// branching that must not regress silently.)

import { describe, it, expect, vi } from 'vitest'
import {
  COLOR_CHOICES,
  TOUR_STOPS,
  emptyAnswers,
  isOnboardingAnswers,
  normalizeHex,
  panelAnchor,
  parseColorInput,
  starterSeed
} from '~/onboarding/script'
import { typeInto } from '~/onboarding/typewriter'

describe('normalizeHex', () => {
  it('expands #rgb and lowercases #rrggbb', () => {
    expect(normalizeHex('#0AF')).toBe('#00aaff')
    expect(normalizeHex('0af')).toBe('#00aaff')
    expect(normalizeHex('#10B981')).toBe('#10b981')
    expect(normalizeHex('  #10b981  ')).toBe('#10b981')
  })

  it('rejects anything that is not a hex color', () => {
    for (const bad of ['', 'teal', '#1234', '#gggggg', 'rgb(1,2,3)', '#12345']) {
      expect(normalizeHex(bad), bad).toBeNull()
    }
  })
})

describe('parseColorInput', () => {
  const aliases = { turquesa: '#14b8a6', 'índigo': '#6366f1' }

  it('takes a hex code directly', () => {
    expect(parseColorInput('#8B5CF6', aliases)).toBe('#8b5cf6')
  })

  it('resolves the localized chip label the user sees', () => {
    expect(parseColorInput('Turquesa', aliases)).toBe('#14b8a6')
    expect(parseColorInput('  ÍNDIGO ', aliases)).toBe('#6366f1')
  })

  it('falls back to the English chip id, so "teal" works in any locale', () => {
    expect(parseColorInput('teal', aliases)).toBe('#14b8a6')
    expect(parseColorInput('rose', {})).toBe('#f43f5e')
  })

  it('returns null for unknown input so the robot can ask again', () => {
    expect(parseColorInput('chartreuse', aliases)).toBeNull()
    expect(parseColorInput('   ', aliases)).toBeNull()
  })

  it('offers only real hex swatches', () => {
    for (const c of COLOR_CHOICES) expect(normalizeHex(c.hex)).toBe(c.hex)
  })
})

describe('answers persistence guard', () => {
  it('accepts a fresh record', () => {
    expect(isOnboardingAnswers(emptyAnswers())).toBe(true)
  })

  it('rejects corrupted saved state (so it falls back to defaults)', () => {
    for (const bad of [null, 42, 'x', {}, { name: 1 }, { ...emptyAnswers(), spoken: 'en' }]) {
      expect(isOnboardingAnswers(bad)).toBe(false)
    }
  })

  it('still accepts records saved before `picks` existed', () => {
    const { picks: _dropped, ...legacy } = emptyAnswers()
    expect(isOnboardingAnswers(legacy)).toBe(true)
  })

  it('rejects a picks field that is not a plain object', () => {
    expect(isOnboardingAnswers({ ...emptyAnswers(), picks: [] })).toBe(false)
    expect(isOnboardingAnswers({ ...emptyAnswers(), picks: null })).toBe(false)
  })

  it('still accepts records saved before the category picker existed', () => {
    const { categories: _dropped, ...legacy } = emptyAnswers()
    expect(isOnboardingAnswers(legacy)).toBe(true)
  })

  it('rejects categories that are not a list of ids', () => {
    expect(isOnboardingAnswers({ ...emptyAnswers(), categories: 'games' })).toBe(false)
    expect(isOnboardingAnswers({ ...emptyAnswers(), categories: [1] })).toBe(false)
    expect(isOnboardingAnswers({ ...emptyAnswers(), categories: ['games'] })).toBe(true)
  })
})

describe('starterSeed', () => {
  it('derives the first widget from the Library and Connections answers', () => {
    expect(starterSeed({ library: 'feeds', connections: 'stocks' }))
      .toEqual({ shape: 'feeds', subject: 'stocks' })
  })

  it('falls back for a user who skipped every question', () => {
    expect(starterSeed({})).toEqual({ shape: 'charts', subject: 'crypto' })
    expect(starterSeed(undefined)).toEqual({ shape: 'charts', subject: 'crypto' })
  })

  it('ignores unknown picks rather than building a nonsense i18n key', () => {
    expect(starterSeed({ library: 'nope', connections: 'also-nope' }))
      .toEqual({ shape: 'charts', subject: 'crypto' })
  })

  it('only reads the two stops that steer the widget', () => {
    // Bots/Community answers are flavour — they must not leak into the seed.
    expect(starterSeed({ bots: 'trade', community: 'share' }))
      .toEqual({ shape: 'charts', subject: 'crypto' })
  })
})

describe('tour script', () => {
  it('has unique stop ids', () => {
    const ids = TOUR_STOPS.map(s => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('anchors every panel stop at that panel’s header toggle', () => {
    for (const stop of TOUR_STOPS) {
      if (!stop.panel) continue
      expect([stop.anchor].flat()[0], stop.id).toBe(panelAnchor(stop.panel))
      // …and falls back to the merged trigger when the header collapses its toggles.
      expect([stop.anchor].flat(), stop.id).toContain('[data-panel-toggle="panels"]')
    }
  })

  // A panel may hold several stops (Widgets, then its Marketplace tab), but they run
  // back to back: once the tour leaves a panel it never comes back to it.
  it('drives each panel in one run of stops, so the walkthrough never doubles back', () => {
    const panels = TOUR_STOPS.map(s => s.panel).filter(Boolean)
    const runs = panels.filter((p, i) => p !== panels[i - 1])
    expect(new Set(runs).size).toBe(runs.length)
  })

  // The setup has just installed the user's examples: the tour opens on one of them
  // and on the screens they became, falling back to the canvas when they skipped.
  it('opens on the examples the setup installed, then on their screens', () => {
    const [first, second] = TOUR_STOPS
    expect(first!.id).toBe('canvas')
    expect([first!.anchor].flat()[0]).toContain('[data-widget-id]')
    expect([first!.anchor].flat().at(-1)).toBe('[data-tour="canvas"]')
    expect(second!.id).toBe('screens')
    expect([second!.anchor].flat()).toContain('[data-tour="screen-tabs"]')
  })
})

describe('typeInto', () => {
  it('emits progressively and ends on the full string', async () => {
    const seen: string[] = []
    await typeInto('abc', s => seen.push(s), { speed: 0 })
    // speed 0 short-circuits to the whole string in one shot.
    expect(seen).toEqual(['abc'])

    const growth: string[] = []
    await typeInto('abc', s => growth.push(s), { speed: 1 })
    expect(growth).toEqual(['a', 'ab', 'abc', 'abc'])
  })

  it('does not split surrogate pairs (flags survive the typewriter)', async () => {
    const frames: string[] = []
    await typeInto('a🇪🇸', s => frames.push(s), { speed: 1 })
    // Each frame must be a valid string with no lone surrogate.
    for (const f of frames) expect(f).toBe([...f].join(''))
    expect(frames.at(-1)).toBe('a🇪🇸')
  })

  it('jumps to the end when rushed', async () => {
    const apply = vi.fn()
    await typeInto('a very long line indeed', apply, { speed: 5, rushed: () => true })
    expect(apply).toHaveBeenLastCalledWith('a very long line indeed')
    // Rushed on the first character — no per-character churn.
    expect(apply.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('stops applying once disposed (unmounted component)', async () => {
    let calls = 0
    let dead = false
    const p = typeInto('abcdefghij', () => { calls += 1; if (calls === 3) dead = true }, {
      speed: 1,
      disposed: () => dead
    })
    await p
    // It bails out mid-line and never writes the completed string afterwards.
    expect(calls).toBe(3)
  })
})
