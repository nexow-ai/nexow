// @vitest-environment node
//
// The Kwami panel hands these values straight to shader uniforms, and they arrive
// from places nobody controls: restored localStorage, a cloud-synced settings doc
// written by another build, a hand-edited key. So the clamping is the contract.
//
// `~/kwami/blobConfig` imports `kwami` for TYPES ONLY, which is what lets this run
// in the node environment without pulling three.js — if someone turns one of those
// into a runtime import, this file stops loading and says so.
import { describe, it, expect } from 'vitest'
import {
  BLOB_LIMITS,
  DEFAULT_BLOB_CONFIG,
  applyBlobConfig,
  blobConfigFromPreset,
  sanitizeBlobConfig,
  type BlobSetters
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

  it('flattens a preset onto the panel knobs without clamping it', () => {
    expect(blobConfigFromPreset(rgbPulse)).toEqual({
      skin: 'radial',
      colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
      scale: 3.2,
      spikes: { x: 0.8, y: 1.2, z: 0.6 },
      rotation: { x: 0.02, y: 0, z: 0 },
      shininess: 80,
      opacity: 1,
      wireframe: false
    })
  })

  it('survives a preset that only sets part of the blob', () => {
    const out = blobConfigFromPreset({ id: 'x', name: 'X', icon: '', blob: {} })
    expect(out).toEqual(DEFAULT_BLOB_CONFIG)
  })
})

describe('applyBlobConfig', () => {
  it('sets the skin FIRST, so the swap cannot stamp stale values back', () => {
    // BlobXyz.setSkin swaps in another pre-built material and carries the CURRENT
    // color/opacity/shininess/wireframe across. Applied last it would undo every
    // other setter in the same pass, so the order is the behavior under test.
    const calls: string[] = []
    const spy = new Proxy({} as BlobSetters, {
      get: (_t, prop: string) => (...args: unknown[]) => calls.push(`${prop}:${args.join(',')}`)
    })

    applyBlobConfig(spy, { ...DEFAULT_BLOB_CONFIG, skin: 'chrome', wireframe: true })

    expect(calls[0]).toBe('setSkin:chrome')
    expect(calls).toContain('setColors:#ff0066,#00ff66,#6600ff')
    expect(calls).toContain('setWireframe:true')
    expect(calls.indexOf('setSkin:chrome')).toBeLessThan(calls.indexOf('setWireframe:true'))
  })
})
