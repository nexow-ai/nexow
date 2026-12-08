// @vitest-environment node
//
// The non-blob avatars' looks and the avatar document. They arrive from synced settings
// nobody controls, and they are pushed at shader setters — so the clamping and the
// "only what changed" applier are the contract.
import { describe, expect, it, vi } from 'vitest'
import { AVATAR_CONFIG_KEY, defaultAvatarConfig, safeMediaUrl, sanitizeAvatarConfig, sceneBackgroundConfig } from '~/kwami/avatarConfig'
import { applyLookDiff, blackHoleLookFromPreset, blackHolePose, defaultLook, eyeLookFromPreset, LOOK_FIELDS, randomLook, sanitizeLook, withChoice } from '~/kwami/looks'
import { SETTINGS_DOC_KEYS } from '~/sync/docTypes'

describe('looks', () => {
  it('defaults pass their own sanitizer for every renderer', () => {
    for (const id of ['black-hole', 'eye-iris', 'particles-face', 'jarvis', 'eleven'] as const) {
      expect(sanitizeLook(id, defaultLook(id))).toEqual(defaultLook(id))
    }
  })

  it('clamps numbers, rejects bad colors/choices, drops unknown keys', () => {
    const l = sanitizeLook('black-hole', { coreRadius: 99, hot: 'red', colorScheme: 'disco', evil: 1 })
    expect(l.coreRadius).toBe(3)
    expect(l.hot).toBe('#ffffff')
    expect(l.colorScheme).toBe('classic')
    expect(l).not.toHaveProperty('evil')
    expect(sanitizeLook('jarvis', { title: 'x'.repeat(80) }).title).toHaveLength(24)
  })

  it('a scheme brings its colors', () => {
    const l = withChoice('black-hole', defaultLook('black-hole'), 'colorScheme', 'ice')
    expect(l).toMatchObject({ colorScheme: 'ice', mid1: '#aaffff', outer: '#0066cc' })
  })

  it('applies only what changed, batching color setters', () => {
    const target = { setCoreRadius: vi.fn(), setColors: vi.fn(), setColorScheme: vi.fn(), setGlowIntensity: vi.fn() }
    const prev = defaultLook('black-hole')
    applyLookDiff('black-hole', target, prev, { ...prev, coreRadius: 2, hot: '#000000', mid1: '#111111' })
    expect(target.setCoreRadius).toHaveBeenCalledWith(2)
    expect(target.setGlowIntensity).not.toHaveBeenCalled()
    expect(target.setColors).toHaveBeenCalledTimes(1)
    expect(target.setColors).toHaveBeenCalledWith({ hot: '#000000', mid1: '#111111' })
  })

  it('re-applies colors after a palette setter (it repaints everything)', () => {
    const target = { setPalettePreset: vi.fn(), setColors: vi.fn() }
    const prev = defaultLook('jarvis')
    const next = withChoice('jarvis', prev, 'palettePreset', 'alert-amber')
    applyLookDiff('jarvis', target, prev, next)
    expect(target.setPalettePreset).toHaveBeenCalledWith('alert-amber')
    expect(target.setColors).toHaveBeenCalledWith(expect.objectContaining({ primary: '#ffb23d' }))
  })

  it("gives Eleven's colours as one ordered pair, both even when one changed", () => {
    const target = { setPalettePreset: vi.fn(), setColors: vi.fn(), setFill: vi.fn() }
    const prev = defaultLook('eleven')
    applyLookDiff('eleven', target, prev, { ...prev, lighter: '#123456' })
    expect(target.setColors).toHaveBeenCalledWith(['#cadcfc', '#123456'])
    expect(target.setPalettePreset).not.toHaveBeenCalled()

    const sunset = withChoice('eleven', prev, 'palettePreset', 'sunset')
    expect(sunset).toMatchObject({ darker: '#f97316', lighter: '#fcd34d' })
    applyLookDiff('eleven', target, prev, { ...sunset, fill: 0.5 })
    expect(target.setPalettePreset).toHaveBeenCalledWith('sunset')
    expect(target.setColors).toHaveBeenLastCalledWith(['#f97316', '#fcd34d'])
    expect(target.setFill).toHaveBeenCalledWith(0.5)
  })

  it('skips setters an older kwami does not have', () => {
    const target = { setIntensity: vi.fn() }
    expect(() => applyLookDiff('jarvis', target, null, defaultLook('jarvis'))).not.toThrow()
    expect(target.setIntensity).toHaveBeenCalledWith(1)
  })

  it('maps kwami presets onto the flat looks', () => {
    const bh = blackHoleLookFromPreset({ colorScheme: { preset: 'fire' }, core: { radius: 1.8 }, disk: { tiltAngle: 0.5 } }, defaultLook('black-hole'))
    expect(bh).toMatchObject({ colorScheme: 'fire', mid1: '#ffcc00', coreRadius: 1.8, diskTiltAngle: 0.5 })
    const eye = eyeLookFromPreset({ palettePreset: 'blue-grey', geometry: { pupilRadius: 0.3 } }, defaultLook('eye-iris'))
    expect(eye).toMatchObject({ palettePreset: 'blue-grey', pupilRadius: 0.3 })
  })

  it('randomizes inside every range and keeps size, sound and text', () => {
    for (const id of ['black-hole', 'eye-iris', 'particles-face', 'jarvis', 'eleven'] as const) {
      const base = defaultLook(id)
      const r = randomLook(id, base, () => 0.999)
      expect(sanitizeLook(id, r)).toEqual(r)
      expect(r.scale).toBe(base.scale)
      for (const f of LOOK_FIELDS[id]) if (f.section === 'audio' || f.kind === 'text') expect(r[f.key]).toBe(base[f.key])
    }
  })

  it("keeps the black hole's drag pose clamped, off the setters and out of the randomizer", () => {
    const look = sanitizeLook('black-hole', { ...defaultLook('black-hole'), orientX: 90, orientY: 400, orientZ: -5 })
    expect(blackHolePose(look)).toEqual({ x: 90, y: 359, z: 0 })
    const target = { setScale: vi.fn() }
    applyLookDiff('black-hole', target, defaultLook('black-hole'), look)
    expect(target.setScale).not.toHaveBeenCalled()
    expect(randomLook('black-hole', look, () => 0.999)).toMatchObject({ orientX: 90, orientY: 359, orientZ: 0 })
  })
})

describe('avatar config', () => {
  it('sanitizes garbage to the default and keeps a valid renderer', () => {
    expect(sanitizeAvatarConfig(null)).toEqual(defaultAvatarConfig())
    expect(sanitizeAvatarConfig({ renderer: 'jarvis' }).renderer).toBe('jarvis')
    expect(sanitizeAvatarConfig({ renderer: 'eleven' }).renderer).toBe('eleven')
    expect(sanitizeAvatarConfig({ renderer: 'crystal-ball' }).renderer).toBe('blob-xyz')
  })

  it('only takes https media, and falls back to the stage without a URL', () => {
    expect(safeMediaUrl('javascript:alert(1)')).toBe('')
    expect(safeMediaUrl('http://x.io/a.jpg')).toBe('')
    expect(safeMediaUrl('https://x.io/a.jpg')).toBe('https://x.io/a.jpg')
    expect(sanitizeAvatarConfig({ scene: { background: 'video', url: 'data:video/mp4;base64,AAA' } }).scene.background).toBe('stage')
  })

  it('maps scenes to the library background config', () => {
    const s = sanitizeAvatarConfig({ scene: { background: 'image', url: 'https://x.io/a.jpg', fit: 'contain' } }).scene
    expect(sceneBackgroundConfig(s)).toEqual({ type: 'image', image: { url: 'https://x.io/a.jpg', fit: 'contain', opacity: 1 } })
    expect(sceneBackgroundConfig({ ...s, background: 'stage' })).toEqual({ type: 'transparent' })
  })

  it('syncs per account with the voice settings', () => {
    expect(SETTINGS_DOC_KEYS.has(AVATAR_CONFIG_KEY)).toBe(true)
    expect(SETTINGS_DOC_KEYS.has('nexow-kwami-voice')).toBe(true)
  })
})
