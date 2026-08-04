// Which live widgets are showing a host-level embed, and of what.
//
// This exists because of one asymmetry: ctx.embed.web()/media() do NOT render
// inside the sandbox — the host lays a real <iframe> over it and hides it — while
// a thumbnail is rasterized INSIDE the sandbox. So for any widget listed here the
// stored capture is a white rectangle, and the widgets panel has to show the site
// instead (and the capture pipeline has to skip it).

import { describe, it, expect, beforeEach } from 'vitest'
import { useWidgetEmbeds } from '~/composables/widgets/useWidgetEmbeds'
import type { EmbeddedMedia } from '~/widgets/embedMedia'

const webPage = (url: string): EmbeddedMedia => ({
  kind: 'iframe',
  provider: 'web',
  url,
  title: 'A page',
  allow: 'fullscreen'
})

describe('useWidgetEmbeds', () => {
  beforeEach(() => {
    const { embeds } = useWidgetEmbeds()
    embeds.value = {}
  })

  it('records what a widget is embedding, and forgets it on teardown', () => {
    const e = useWidgetEmbeds()
    expect(e.embedUrlFor('w1')).toBeUndefined()

    e.setWidgetEmbed('w1', webPage('https://www.bloomberg.com/markets'))
    expect(e.embedUrlFor('w1')).toBe('https://www.bloomberg.com/markets')

    e.setWidgetEmbed('w1', null)
    expect(e.embedUrlFor('w1')).toBeUndefined()
  })

  it('follows a widget re-pointed at another site', () => {
    const e = useWidgetEmbeds()
    e.setWidgetEmbed('w1', webPage('https://a.example/1'))
    e.setWidgetEmbed('w1', webPage('https://b.example/2'))

    expect(e.embedUrlFor('w1')).toBe('https://b.example/2')
  })

  // The camera's `device:camera` is not a site: there is nothing to unfurl and no
  // favicon to fetch, so that widget keeps the ordinary glyph.
  it('leaves a camera embed out', () => {
    const e = useWidgetEmbeds()
    e.setWidgetEmbed('w1', { kind: 'camera', provider: 'device', url: 'device:camera', title: 'Camera' })

    expect(e.embedUrlFor('w1')).toBeUndefined()
  })

  // Clearing a widget that was never listed must not churn the map — every widget
  // clears itself on unmount, and this is shared reactive state.
  it('is a no-op when clearing something that was never recorded', () => {
    const e = useWidgetEmbeds()
    const before = e.embeds.value
    e.setWidgetEmbed('never-embedded', null)

    expect(e.embeds.value).toBe(before)
  })
})
