// What size a marketplace card OPENS at, before anybody resizes it.
//
// This is where the mosaic comes from. A shelf where every listing is the same
// rectangle is a list with extra steps, and a shelf where sizes are random is
// noise — so the default is earned by content: a listing with something to look at
// (a running widget, the author's screenshot) opens big, a layout wireframe opens
// wide-but-short, and a card that is only words opens small.
//
// The rhythm rule matters as much as the sizes: without it, a shelf of widgets
// would be an unbroken grid of identical 2×2s, which reads as a waffle rather than
// as a mosaic.

import { describe, it, expect } from 'vitest'
import { defaultAssetSpan } from '~/composables/marketplace/useMarketplaceTileSpans'

const base = { kind: 'widget' as const, index: 0, hasPreview: false, hasCover: false }

describe('defaultAssetSpan', () => {
  it('gives a runnable widget room to be judged', () => {
    expect(defaultAssetSpan({ ...base, hasPreview: true })).toEqual({ x: 2, y: 2 })
  })

  it('treats the author’s own screenshot as worth the same room', () => {
    // A locked listing has no preview to run — the cover shot IS the pitch.
    expect(defaultAssetSpan({ ...base, hasCover: true })).toEqual({ x: 2, y: 2 })
  })

  it('breaks the grid up with a full-width card every seventh showcase', () => {
    expect(defaultAssetSpan({ ...base, hasPreview: true, index: 3 })).toEqual({ x: 3, y: 2 })
    expect(defaultAssetSpan({ ...base, hasPreview: true, index: 10 })).toEqual({ x: 3, y: 2 })
    expect(defaultAssetSpan({ ...base, hasPreview: true, index: 4 })).toEqual({ x: 2, y: 2 })
  })

  it('lays a layout wireframe out wide and short — it reads fine at half height', () => {
    expect(defaultAssetSpan({ ...base, kind: 'screen' })).toEqual({ x: 2, y: 1 })
    expect(defaultAssetSpan({ ...base, kind: 'workspace' })).toEqual({ x: 2, y: 1 })
  })

  it('opens a spec-only listing compact', () => {
    expect(defaultAssetSpan({ ...base, kind: 'bot' })).toEqual({ x: 1, y: 1 })
    expect(defaultAssetSpan({ ...base, kind: 'agent' })).toEqual({ x: 1, y: 1 })
    expect(defaultAssetSpan({ ...base, kind: 'theme' })).toEqual({ x: 1, y: 1 })
  })

  // The rhythm offset applies to showcase cards only: a shelf of compact cards must
  // not sprout a random wide one.
  it('does not widen a compact card just because of where it sits', () => {
    expect(defaultAssetSpan({ ...base, kind: 'bot', index: 3 })).toEqual({ x: 1, y: 1 })
  })
})
