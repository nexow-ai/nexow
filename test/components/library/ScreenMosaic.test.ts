import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ScreenMosaic from '~/components/library/ScreenMosaic.vue'

// A workspace's screens as one picture: each screen's own picture in its cell, art with
// the name for one never photographed, and "+N" past four.
describe('LibraryScreenMosaic', () => {
  const PICTURE = 'data:image/jpeg;base64,c2hvdA=='
  const cells = (n: number, pictured = n) =>
    Array.from({ length: n }, (_, i) => ({ picture: i < pictured ? PICTURE : null, title: `S${i + 1}` }))

  type MosaicProps = {
    cells: { picture: string | null; title: string }[]
    total?: number
    shape?: 'landscape' | 'portrait'
  }
  const mosaic = (props: MosaicProps) => mountSuspended(ScreenMosaic, { props })
  const grid = (w: Awaited<ReturnType<typeof mosaic>>) => w.find('[data-testid="library-screen-mosaic"]').classes()

  it('fills the card with one screen', async () => {
    const wrapper = await mosaic({ cells: cells(1) })
    expect(grid(wrapper)).toContain('grid-cols-1')
    expect(wrapper.findAll('[data-testid="library-screen-mosaic-picture"]')).toHaveLength(1)
  })

  it('sets two side by side, stacked on a portrait card', async () => {
    expect(grid(await mosaic({ cells: cells(2) }))).toContain('grid-cols-2')
    expect(grid(await mosaic({ cells: cells(2), shape: 'portrait' }))).toContain('grid-rows-2')
  })

  it('shares a 2×2 grid between three or four, and counts the rest', async () => {
    const wrapper = await mosaic({ cells: cells(6), total: 6 })
    expect(grid(wrapper)).toEqual(expect.arrayContaining(['grid-cols-2', 'grid-rows-2']))
    expect(wrapper.findAll('[data-testid="library-screen-mosaic-cell"]')).toHaveLength(4)
    expect(wrapper.find('[data-testid="library-screen-mosaic-more"]').text()).toBe('+2')
  })

  it('keeps a screen never photographed as its name on art', async () => {
    const wrapper = await mosaic({ cells: cells(3, 1) })
    expect(wrapper.findAll('[data-testid="library-screen-mosaic-picture"]')).toHaveLength(1)
    const art = wrapper.findAll('[data-testid="library-screen-mosaic-art"]')
    expect(art.map((a) => a.text())).toEqual(['S2', 'S3'])
    expect(wrapper.find('[data-testid="library-screen-mosaic-more"]').exists()).toBe(false)
  })
})
