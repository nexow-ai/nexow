// @vitest-environment node
//
// The software blob is what the panel draws when WebGL2 cannot start. These checks
// stay on the pixel buffer so they don't need a canvas, a GPU, or the kwami library.
import { describe, it, expect } from 'vitest'
import { renderBlobPixels } from '~/kwami/softwareBlob'
import { DEFAULT_BLOB_CONFIG, type KwamiBlobConfig } from '~/kwami/blobConfig'

const ANGLES = { x: 0.4, y: 0.2, z: 0.1 }

function paint(config: KwamiBlobConfig, size = 80): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(size * size * 4)
  renderBlobPixels(pixels, size, size, config, ANGLES, 0.4)
  return pixels
}

function opaqueCount(pixels: Uint8ClampedArray): number {
  let n = 0
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 16) n++
  return n
}

function sample(pixels: Uint8ClampedArray, size: number, x: number, y: number) {
  const o = (y * size + x) * 4
  return [pixels[o], pixels[o + 1], pixels[o + 2], pixels[o + 3]]
}

describe('renderBlobPixels', () => {
  it('draws a blob in the middle and leaves the corners empty', () => {
    const pixels = paint(DEFAULT_BLOB_CONFIG)
    const center = sample(pixels, 80, 40, 40)
    const corner = sample(pixels, 80, 2, 2)
    expect(center[3]).toBeGreaterThan(16)
    expect(corner[3]).toBe(0)
    expect(opaqueCount(pixels)).toBeGreaterThan(400)
  })

  it('grows when the size knob goes up', () => {
    const small = opaqueCount(paint({ ...DEFAULT_BLOB_CONFIG, scale: 1.5 }))
    const large = opaqueCount(paint({ ...DEFAULT_BLOB_CONFIG, scale: 5 }))
    expect(large).toBeGreaterThan(small * 1.5)
  })

  it('takes its color from the config', () => {
    const red = paint({
      ...DEFAULT_BLOB_CONFIG,
      skin: 'radial',
      colors: { x: '#ff0000', y: '#ff0000', z: '#ff0000' }
    })
    const blue = paint({
      ...DEFAULT_BLOB_CONFIG,
      skin: 'radial',
      colors: { x: '#0000ff', y: '#0000ff', z: '#0000ff' }
    })
    const r = sample(red, 80, 40, 40)
    const b = sample(blue, 80, 40, 40)
    expect(r[0]).toBeGreaterThan(r[2]!)
    expect(b[2]).toBeGreaterThan(b[0]!)
  })

  it('draws a banded skin as stripes rather than one flat color', () => {
    const pixels = paint({
      ...DEFAULT_BLOB_CONFIG,
      skin: 'banded',
      colors: { x: '#ff0000', y: '#00ff00', z: '#0000ff' },
      spikes: { x: 0, y: 0, z: 0 }
    }, 96)
    let red = 0
    let green = 0
    let blue = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]! < 16) continue
      if (pixels[i]! > pixels[i + 1]! && pixels[i]! > pixels[i + 2]!) red++
      else if (pixels[i + 1]! > pixels[i]! && pixels[i + 1]! > pixels[i + 2]!) green++
      else if (pixels[i + 2]! > pixels[i]! && pixels[i + 2]! > pixels[i + 1]!) blue++
    }
    expect(red).toBeGreaterThan(20)
    expect(green).toBeGreaterThan(20)
    expect(blue).toBeGreaterThan(20)
  })

  it('glow brightens the blob, most at its rim', () => {
    const brightness = (pixels: Uint8ClampedArray) => {
      let sum = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3]! > 16) sum += pixels[i]! + pixels[i + 1]! + pixels[i + 2]!
      }
      return sum
    }
    // Glow off explicitly: the default look carries a little rim glow of its own.
    const dull = { ...DEFAULT_BLOB_CONFIG, colors: { x: '#404040', y: '#404040', z: '#404040' }, shininess: 0, lightIntensity: 0 }
    expect(brightness(paint({ ...dull, lightIntensity: 3 }))).toBeGreaterThan(brightness(paint(dull)) * 1.3)
  })

  it('wireframe covers fewer pixels than the solid blob', () => {
    const solid = opaqueCount(paint(DEFAULT_BLOB_CONFIG))
    const wire = opaqueCount(paint({ ...DEFAULT_BLOB_CONFIG, wireframe: true }))
    expect(wire).toBeGreaterThan(30)
    expect(wire).toBeLessThan(solid)
  })
})
