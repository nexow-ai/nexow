// @vitest-environment node
//
// The Kwami panel hands these values straight to shader uniforms, and they arrive
// from places nobody controls: restored localStorage, a cloud-synced settings doc
// written by another build, a hand-edited key. So the clamping is the contract.
//
// `~/kwami/blobConfig` imports `kwami` for TYPES ONLY, which is what lets this run
// in the node environment without pulling three.js — if someone turns one of those
// into a runtime import, this file stops loading and says so.
import { describe, it, expect, vi } from 'vitest'
import {
  BLOB_CAMERA,
  BLOB_CONFIG_REV,
  BLOB_LIMITS,
  DEFAULT_BLOB_CONFIG,
  STAGE_PIXEL_BUDGET,
  DEFAULT_INTERACTION,
  INTERACTION_LIMITS,
  applyBlobConfig,
  applyBlobConfigDiff,
  applyBlobOrientation,
  blobConfigFromPreset,
  blobLook,
  fittedBlobScale,
  orientationFromRadians,
  sanitizeBlobConfig,
  sanitizeInteraction,
  stagePixelRatio,
  turnByDrag,
  type BlobSetters,
  type KwamiBlobConfig
} from '~/kwami/blobConfig'

describe('sanitizeBlobConfig', () => {
  it('falls back to the default for junk input', () => {
    expect(sanitizeBlobConfig(null)).toEqual(DEFAULT_BLOB_CONFIG)
    expect(sanitizeBlobConfig('nope')).toEqual(DEFAULT_BLOB_CONFIG)
    expect(sanitizeBlobConfig([])).toEqual(DEFAULT_BLOB_CONFIG)
  })

  it('keeps the good keys of a partial record and defaults the rest', () => {
    const out = sanitizeBlobConfig({ shininess: 42, colors: { x: '#010203' } })
    expect(out.shininess).toBe(42)
    expect(out.colors.x).toBe('#010203')
    // The two colors that were absent, and every other knob, stay at the default —
    // a record that lost one key must not cost the user their whole blob.
    expect(out.colors.y).toBe(DEFAULT_BLOB_CONFIG.colors.y)
    expect(out.scale).toBe(DEFAULT_BLOB_CONFIG.scale)
  })

  it('clamps numbers into range instead of rejecting them', () => {
    const out = sanitizeBlobConfig({
      scale: 999,
      opacity: -5,
      spikes: { x: 100, y: -100, z: 1 },
      shininess: Number.POSITIVE_INFINITY
    })
    expect(out.scale).toBe(BLOB_LIMITS.scale.max)
    expect(out.opacity).toBe(BLOB_LIMITS.opacity.min)
    expect(out.spikes).toEqual({ x: BLOB_LIMITS.spikes.max, y: BLOB_LIMITS.spikes.min, z: 1 })
    // Infinity/NaN are not "the max", they are not numbers we can use at all.
    expect(out.shininess).toBe(DEFAULT_BLOB_CONFIG.shininess)
  })

  it('rejects anything that is not a 6-digit hex color', () => {
    const out = sanitizeBlobConfig({ colors: { x: 'red', y: '#abc', z: '#AABBCC' } })
    expect(out.colors.x).toBe(DEFAULT_BLOB_CONFIG.colors.x)
    expect(out.colors.y).toBe(DEFAULT_BLOB_CONFIG.colors.y)
    expect(out.colors.z).toBe('#AABBCC')
  })

  it('wraps the pose instead of clamping it', () => {
    const out = sanitizeBlobConfig({ orientation: { x: -10, y: 360, z: 725.4 } })
    expect(out.orientation).toEqual({ x: 350, y: 0, z: 5 })
  })

  it('snaps the detail to the slider step, so a synced odd value costs no extra rebuild', () => {
    expect(sanitizeBlobConfig({ resolution: 163 }).resolution).toBe(160)
    expect(sanitizeBlobConfig({ resolution: 280 }).resolution).toBe(BLOB_LIMITS.resolution.max)
  })

  // The first version of the panel stored eight knobs, and its default was the flat
  // disc this rewrite exists to fix.
  const legacyDefault = {
    skin: 'radial',
    colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
    scale: 3.2,
    spikes: { x: 0.3, y: 0.3, z: 0.3 },
    rotation: { x: 0.002, y: 0.003, z: 0.001 },
    shininess: 80,
    opacity: 1,
    wireframe: false
  }

  it('moves an untouched first-version default to the new default', () => {
    expect(sanitizeBlobConfig(legacyDefault)).toEqual(DEFAULT_BLOB_CONFIG)
    // Key order is not part of the match: a synced doc may have been re-serialised.
    const { wireframe, skin, ...rest } = legacyDefault
    expect(sanitizeBlobConfig({ wireframe, ...rest, skin })).toEqual(DEFAULT_BLOB_CONFIG)
  })

  it('keeps a customised first-version record and fills only the new knobs', () => {
    const out = sanitizeBlobConfig({ ...legacyDefault, skin: 'chrome', spikes: { x: 1, y: 2, z: 3 } })
    expect(out.skin).toBe('chrome')
    expect(out.spikes).toEqual({ x: 1, y: 2, z: 3 })
    expect(out.amplitude).toEqual(DEFAULT_BLOB_CONFIG.amplitude)
    expect(out.time).toEqual(DEFAULT_BLOB_CONFIG.time)
    expect(out.resolution).toBe(DEFAULT_BLOB_CONFIG.resolution)
  })

  it('does not treat a current record that happens to match the old values as legacy', () => {
    const out = sanitizeBlobConfig({ ...legacyDefault, amplitude: { x: 1, y: 1, z: 1 } })
    expect(out.spikes).toEqual({ x: 0.3, y: 0.3, z: 0.3 })
  })

  it('hands back fresh objects, never the default\'s own vectors', () => {
    const out = sanitizeBlobConfig(null)
    expect(out.spikes).not.toBe(DEFAULT_BLOB_CONFIG.spikes)
    expect(sanitizeBlobConfig(legacyDefault).spikes).not.toBe(DEFAULT_BLOB_CONFIG.spikes)
  })
})

describe('blobConfigFromPreset', () => {
  // The shape of a real entry of kwami's `avatarBlobPresets` (RGB Pulse), inlined so
  // this stays a node test. It is also the fastest-spinning preset the library
  // ships, which is what BLOB_LIMITS.rotation.max is sized for: flattening it must
  // not clamp its spin.
  const rgbPulse = {
    id: 'rgb-pulse',
    name: 'RGB Pulse',
    icon: 'ph:lightning-duotone',
    blob: {
      skin: {
        type: 'radial' as const,
        colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
        opacity: 1,
        shininess: 80,
        lightIntensity: 1.3,
        wireframe: false,
        glassMode: false,
        resolution: 200
      },
      shape: {
        scale: 3.2,
        position: { x: 56, y: 208, z: 78 },
        spikes: { x: 0.8, y: 1.2, z: 0.6 },
        amplitude: { x: 1.5, y: 0.8, z: 1.2 }
      },
      animation: {
        time: { x: 12, y: 9, z: 14 },
        rotation: { x: 0.02, y: 0, z: 0 },
        breathing: 0.02
      }
    }
  }

  it('maps EVERY look knob of a preset, without clamping it', () => {
    // The first version kept eight knobs and dropped amplitude, time, glow, pose,
    // breathing and detail — which is what flattened every preset on the way in.
    expect(blobConfigFromPreset(rgbPulse)).toEqual({
      skin: 'radial',
      colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
      scale: 3.2,
      spikes: { x: 0.8, y: 1.2, z: 0.6 },
      amplitude: { x: 1.5, y: 0.8, z: 1.2 },
      time: { x: 12, y: 9, z: 14 },
      rotation: { x: 0.02, y: 0, z: 0 },
      orientation: { x: 56, y: 208, z: 78 },
      breathing: 0.02,
      shininess: 80,
      lightIntensity: 1.3,
      opacity: 1,
      wireframe: false,
      resolution: 200
    })
  })

  it('caps the glow where the shaders already saturate', () => {
    // Midnight ships lightIntensity 200.5; every skin reads clamp(light / 2.5, 0, 3),
    // so 7.5 renders identically and keeps the slider usable.
    const midnight = blobConfigFromPreset({
      ...rgbPulse,
      blob: { ...rgbPulse.blob, skin: { ...rgbPulse.blob.skin, lightIntensity: 200.5 } }
    })
    expect(midnight.lightIntensity).toBe(BLOB_LIMITS.lightIntensity.max)
    expect(BLOB_LIMITS.lightIntensity.max).toBe(7.5)
  })

  it('survives a preset that only sets part of the blob', () => {
    const out = blobConfigFromPreset({ id: 'x', name: 'X', icon: '', blob: {} })
    expect(out).toEqual(blobLook(DEFAULT_BLOB_CONFIG))
  })

  it('is a LOOK only — applying it over a config keeps the interaction settings', () => {
    // Picking "Lava" must not switch your right-click back on.
    const mine = sanitizeBlobConfig({
      interaction: { rightClick: { enabled: false, action: 'none' }, drag: { enabled: false, sensitivity: 2 } }
    })
    const look = blobConfigFromPreset(rgbPulse)
    expect('interaction' in look).toBe(false)
    expect('rev' in look).toBe(false)
    const next = sanitizeBlobConfig({ ...mine, ...look })
    expect(next.interaction).toEqual(mine.interaction)
    expect(next.spikes).toEqual(rgbPulse.blob.shape.spikes)
  })
})

describe('applyBlobConfig', () => {
  it('sets the skin FIRST, so the swap cannot stamp stale values back', () => {
    // BlobXyz.setSkin swaps in another pre-built material and carries the CURRENT
    // color/opacity/shininess/wireframe across. Applied last it would undo every
    // other setter in the same pass, so the order is the behavior under test.
    const { blob, calls } = spyBlob()

    applyBlobConfig(blob, { ...DEFAULT_BLOB_CONFIG, skin: 'chrome', wireframe: true })

    expect(calls[0]).toBe('setSkin:chrome')
    expect(calls).toContain('setColors:#ff0066,#00ff66,#6600ff')
    expect(calls).toContain('setWireframe:true')
    expect(calls.indexOf('setSkin:chrome')).toBeLessThan(calls.indexOf('setWireframe:true'))
  })

  it('drives the noise field, the glow and the breathing', () => {
    const { blob, calls } = spyBlob()

    applyBlobConfig(blob, { ...DEFAULT_BLOB_CONFIG, lightIntensity: 1.5, breathing: 0.08 })

    expect(calls).toContain('setSpikes:3.1,3.6,2.8')
    expect(calls).toContain('setAmplitude:0.95,1,0.88')
    expect(calls).toContain('setTime:1,1,1')
    expect(calls).toContain('setLightIntensity:1.5')
    expect(blob.audioEffects.breathing).toBe(0.08)
  })

  it('leaves the mesh detail and the pose alone — the panel applies those only on change', () => {
    // A rebuild on every slider tick would hitch, and re-posing would snap the spin
    // back; BlobSetters does not even offer the calls, and this pins that.
    const { blob, calls } = spyBlob()
    applyBlobConfig(blob, DEFAULT_BLOB_CONFIG)
    expect(calls.some(c => c.startsWith('setResolution'))).toBe(false)
    expect(calls.some(c => c.startsWith('getMesh'))).toBe(false)
  })
})

describe('fittedBlobScale', () => {
  it('leaves the saved size alone when the stage has room for it', () => {
    // The default panel stage: 380px wide, ~400px tall.
    expect(fittedBlobScale(DEFAULT_BLOB_CONFIG.scale, 380, 402)).toBe(DEFAULT_BLOB_CONFIG.scale)
  })

  it('shrinks the drawn blob on a narrow stage, so it is never cropped at the sides', () => {
    const narrow = fittedBlobScale(DEFAULT_BLOB_CONFIG.scale, 240, 402)
    expect(narrow).toBeLessThan(DEFAULT_BLOB_CONFIG.scale)
    // A sphere this size (with its lobes) must subtend no more than the half-width.
    const halfFov = (BLOB_CAMERA.fov / 2) * (Math.PI / 180)
    const halfWidthAngle = Math.atan(Math.tan(halfFov) * (240 / 402))
    expect(Math.asin((narrow * 1.2) / BLOB_CAMERA.distance)).toBeLessThan(halfWidthAngle)
  })

  it('caps on the shorter axis, whichever it is', () => {
    expect(fittedBlobScale(5, 1400, 300)).toBe(fittedBlobScale(5, 300, 300))
    expect(fittedBlobScale(5, 300, 1400)).toBeLessThan(fittedBlobScale(5, 300, 300))
  })

  it('passes the size through before the stage has been measured', () => {
    expect(fittedBlobScale(4.2, 0, 0)).toBe(4.2)
  })
})

describe('BLOB_CAMERA', () => {
  it('is a real lens, not the library\'s 100° fisheye — and the default blob fits the panel', () => {
    expect(BLOB_CAMERA.fov).toBeLessThan(60)
    // The near side of the blob must stay well clear of the lens.
    expect(BLOB_CAMERA.distance).toBeGreaterThan(BLOB_LIMITS.scale.max * 2)
    expect(fittedBlobScale(DEFAULT_BLOB_CONFIG.scale, 380, 402)).toBe(DEFAULT_BLOB_CONFIG.scale)
  })
})

describe('stagePixelRatio', () => {
  it('supersamples the side-panel stage to 2× on a ~1× screen', () => {
    expect(stagePixelRatio(1.1, 380, 400)).toBe(2)
    expect(stagePixelRatio(1, 380, 400)).toBe(2)
  })

  it('tapers on a big (maximized) stage to stay inside the pixel budget', () => {
    const ratio = stagePixelRatio(1.1, 1030, 876)
    expect(ratio).toBeLessThan(2)
    expect(ratio).toBeGreaterThan(1.1)
    expect((1030 * ratio) * (876 * ratio)).toBeLessThanOrEqual(STAGE_PIXEL_BUDGET + 1)
  })

  it('never drops below the screen\'s own density — that would blur a hi-dpi screen', () => {
    expect(stagePixelRatio(2, 1400, 1000)).toBe(2)
    expect(stagePixelRatio(2.5, 1400, 1000)).toBe(2.5)
  })

  it('caps at 3×, and defaults to 2× before the stage is measured', () => {
    expect(stagePixelRatio(4, 300, 300)).toBe(3)
    expect(stagePixelRatio(1, 0, 0)).toBe(2)
  })
})

describe('applyBlobOrientation', () => {
  it('turns the mesh to the pose in radians', () => {
    const set = vi.fn()
    applyBlobOrientation({ rotation: { set } }, { x: 180, y: 90, z: 0 })
    expect(set).toHaveBeenCalledWith(Math.PI, Math.PI / 2, 0)
  })
})

describe('orientationFromRadians', () => {
  it('turns a spun-on mesh pose back into whole, wrapped degrees', () => {
    expect(orientationFromRadians({ x: Math.PI, y: -Math.PI / 2, z: 4 * Math.PI + 0.01 }))
      .toEqual({ x: 180, y: 270, z: 1 })
  })
})

describe('turnByDrag', () => {
  it('turns like the library mouse drag, scaled by sensitivity', () => {
    const r = { x: 0, y: 0, z: 0 }
    turnByDrag(r, 10, 0, 2)
    expect(r.y).toBeCloseTo(0.2)
    expect(r.z).toBeCloseTo(0.1)
    turnByDrag(r, 0, 10, 1)
    expect(r.x).toBeCloseTo(0.1)
    expect(r.z).toBeCloseTo(0.05)
  })
})

describe('the rev-3 default move', () => {
  // The rev-2 default look — kwami-app's flat radial color wheel, no glow — as a
  // record written before rev existed.
  const rev2Default = {
    ...blobLook(DEFAULT_BLOB_CONFIG),
    skin: 'radial',
    lightIntensity: 0,
    interaction: { ...DEFAULT_INTERACTION, drag: { enabled: false, sensitivity: 2 } }
  }

  it('moves an untouched old default to the new look, keeping its interactions', () => {
    const out = sanitizeBlobConfig(rev2Default)
    expect(blobLook(out)).toEqual(blobLook(DEFAULT_BLOB_CONFIG))
    expect(out.skin).toBe('plasma')
    expect(out.interaction.drag).toEqual({ enabled: false, sensitivity: 2 })
    expect(out.rev).toBe(BLOB_CONFIG_REV)
  })

  it('moves it ONCE: picking the radial look again afterwards sticks', () => {
    // sanitize runs on every slider tick, so without the rev stamp nobody could
    // ever choose the old default look again — it would keep bouncing to plasma.
    const migrated = sanitizeBlobConfig(rev2Default)
    const chosen = sanitizeBlobConfig({ ...migrated, skin: 'radial', lightIntensity: 0 })
    expect(chosen.skin).toBe('radial')
    expect(chosen.lightIntensity).toBe(0)
  })

  it('leaves a customised old record alone', () => {
    const out = sanitizeBlobConfig({ ...rev2Default, shininess: 51 })
    expect(out.skin).toBe('radial')
    expect(out.shininess).toBe(51)
  })

  it('stamps every record it writes with the current rev', () => {
    expect(sanitizeBlobConfig({ skin: 'chrome' }).rev).toBe(BLOB_CONFIG_REV)
    expect(DEFAULT_BLOB_CONFIG.rev).toBe(BLOB_CONFIG_REV)
  })
})

describe('sanitizeInteraction', () => {
  it('gives a record from before interactions existed the defaults', () => {
    const out = sanitizeBlobConfig({ skin: 'chrome', spikes: { x: 1, y: 1, z: 1 } })
    expect(out.interaction).toEqual(DEFAULT_INTERACTION)
    expect(out.interaction).not.toBe(DEFAULT_INTERACTION)
  })

  it('keeps good keys, clamps numbers and refuses unknown actions and cursors', () => {
    const out = sanitizeInteraction({
      click: { enabled: false, action: 'switchRenderer' },
      rightClick: { action: 'think' },
      hover: { highlight: true, cursor: 'zoom-in' },
      drag: { sensitivity: 99 },
      touch: { strength: -1, duration: 1234.6, maxPoints: 7.4 },
      cursorFollow: { enabled: 'yes', sensitivity: 0 }
    })
    // An action this panel cannot run falls back, the toggle beside it survives.
    expect(out.click).toEqual({ enabled: false, action: DEFAULT_INTERACTION.click.action })
    expect(out.rightClick).toEqual({ enabled: true, action: 'think' })
    expect(out.hover).toEqual({ enabled: true, highlight: true, cursor: 'pointer' })
    expect(out.drag.sensitivity).toBe(INTERACTION_LIMITS.dragSensitivity.max)
    expect(out.touch).toEqual({ strength: INTERACTION_LIMITS.touchStrength.min, duration: 1235, maxPoints: 7 })
    expect(out.cursorFollow).toEqual({ enabled: false, sensitivity: INTERACTION_LIMITS.followSensitivity.min })
  })

  it('survives junk', () => {
    expect(sanitizeInteraction(null)).toEqual(DEFAULT_INTERACTION)
    expect(sanitizeInteraction([1, 2])).toEqual(DEFAULT_INTERACTION)
  })
})

describe('applyBlobConfigDiff', () => {
  const base = (): KwamiBlobConfig => sanitizeBlobConfig(null)

  it('does a full apply, skin first, when nothing has been applied yet', () => {
    const { blob, calls } = spyBlob()
    applyBlobConfigDiff(blob, null, base())
    expect(calls[0]).toBe('setSkin:plasma')
    expect(calls).toContain('setTouchStrength:2.5') // strength 1 × the touch gain
    expect(calls).toContain('setCursorFollowEnabled:false')
  })

  it('calls only the setter of the knob that moved — a slider tick is one setter, not twelve', () => {
    const { blob, calls } = spyBlob()
    const prev = base()
    applyBlobConfigDiff(blob, prev, { ...prev, spikes: { x: 2, y: 3.6, z: 2.8 } })
    expect(calls).toEqual(['setSpikes:2,3.6,2.8'])
  })

  it('does nothing when nothing changed (a stage resize that keeps the fitted size)', () => {
    const { blob, calls } = spyBlob()
    const prev = base()
    applyBlobConfigDiff(blob, prev, { ...prev })
    expect(calls).toEqual([])
  })

  it('re-applies everything on a skin change, because setSkin carries state across', () => {
    // setSkin reads the shininess off the OUTGOING material (50 if it has none), so
    // a skin swap alone would quietly lose the saved shine.
    const { blob, calls } = spyBlob()
    const prev = base()
    applyBlobConfigDiff(blob, prev, { ...prev, skin: 'glossy', shininess: 120 })
    expect(calls[0]).toBe('setSkin:glossy')
    expect(calls).toContain('setShininess:120')
    expect(calls).toContain('setColors:#ff0066,#00ff66,#6600ff')
  })

  it('pushes the touch and follow settings, and the breathing without a setter', () => {
    const { blob, calls, audioEffects } = spyBlob()
    const prev = base()
    const next = sanitizeBlobConfig({
      ...prev,
      breathing: 0.1,
      interaction: { ...prev.interaction, touch: { strength: 2, duration: 500, maxPoints: 3 }, cursorFollow: { enabled: true, sensitivity: 1 } }
    })
    applyBlobConfigDiff(blob, prev, next)
    expect(calls).toEqual(['setTouchStrength:5', 'setTouchDuration:500', 'setMaxTouchPoints:3', 'setCursorFollowEnabled:true'])
    expect(audioEffects.breathing).toBe(0.1)
  })
})

function spyBlob() {
  const calls: string[] = []
  const audioEffects: { breathing?: number } = {}
  const blob = new Proxy({} as BlobSetters, {
    get: (_t, prop: string) => prop === 'audioEffects'
      ? audioEffects
      : (...args: unknown[]) => calls.push(`${prop}:${args.join(',')}`)
  })
  return { blob, calls, audioEffects }
}
