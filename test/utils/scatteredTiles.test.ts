// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { tilesLookScattered } from '~/utils/dashboard/scatteredTiles'

const tile = (fx: number, fy: number) => ({ fx, fy, fw: 0.06, fh: 0.1 })

describe('tilesLookScattered', () => {
  it('ignores a couple of tiles', () => {
    expect(tilesLookScattered([tile(0.1, 0.1), tile(0.7, 0.8)])).toBe(false)
  })

  it('leaves a single row alone', () => {
    expect(tilesLookScattered([tile(0, 0), tile(0.07, 0), tile(0.14, 0.01)])).toBe(false)
  })

  it('leaves a docked block alone', () => {
    expect(tilesLookScattered([tile(0, 0), tile(0.07, 0), tile(0, 0.11), tile(0.07, 0.11)])).toBe(false)
  })

  it('spots tiles strewn across the screen', () => {
    expect(tilesLookScattered([tile(0.1, 0.1), tile(0.5, 0.4), tile(0.2, 0.7), tile(0.8, 0.2)])).toBe(true)
  })
})
