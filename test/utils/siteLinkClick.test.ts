// Turning a real click in the app's own DOM (a copilot answer, a search result
// row) into the same report a widget's sandbox posts up. The rules must match the
// sandbox interception in ~/widgets/sandbox.ts, because the SAME link has to
// behave the same way whichever surface rendered it.

import { describe, expect, it } from 'vitest'
import { siteLinkClickFromEvent } from '~/utils/dashboard/siteLinkClick'

/** An anchor in a container, with a rect happy-dom would otherwise report as 0×0. */
function anchor(html: string, rect = { left: 40, top: 60, width: 120, height: 18 }): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.append(host)
  const a = host.querySelector('a, area') as HTMLElement
  a.getBoundingClientRect = () => ({
    ...rect,
    x: rect.left,
    y: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({})
  }) as DOMRect
  return a
}

function click(el: HTMLElement, init: MouseEventInit = {}) {
  const e = new MouseEvent('click', { button: 0, bubbles: true, cancelable: true, ...init })
  Object.defineProperty(e, 'target', { value: el })
  return e
}

describe('siteLinkClickFromEvent', () => {
  it('reports the raw href, the text and the rect', () => {
    const a = anchor('<a href="https://example.com/story">Read <b>it</b></a>')
    expect(siteLinkClickFromEvent(click(a))).toMatchObject({
      href: 'https://example.com/story',
      text: 'Read it',
      alt: false,
      rect: { x: 40, y: 60, w: 120, h: 18 }
    })
  })

  it('carries how the link was painted, so the flyer can start as its twin', () => {
    // Without this the flight begins as a chip in OUR type over the user's text,
    // which reads as a control appearing rather than the link leaving.
    const a = anchor('<a href="https://example.com" style="font-size:19px;color:rgb(1, 2, 3)">x</a>')
    const style = siteLinkClickFromEvent(click(a))?.style
    expect(style?.font).toContain('19px')
    expect(style?.color).toBe('rgb(1, 2, 3)')
  })

  it('reads the RAW attribute, not the resolved .href', () => {
    // The IDL property has already absolutized this to our own origin, which is
    // exactly the distinction classifySiteLink exists to make.
    const a = anchor('<a href="/alice">Alice</a>')
    expect(siteLinkClickFromEvent(click(a))?.href).toBe('/alice')
  })

  it('finds the anchor from a click on something inside it', () => {
    const a = anchor('<a href="https://example.com"><span>deep</span></a>')
    const inner = a.querySelector('span') as HTMLElement
    expect(siteLinkClickFromEvent(click(inner))?.href).toBe('https://example.com')
  })

  it('marks a modifier or middle click as alt', () => {
    const a = anchor('<a href="https://example.com">x</a>')
    expect(siteLinkClickFromEvent(click(a, { metaKey: true }))?.alt).toBe(true)
    expect(siteLinkClickFromEvent(click(a, { ctrlKey: true }))?.alt).toBe(true)
    expect(siteLinkClickFromEvent(click(a, { shiftKey: true }))?.alt).toBe(true)
    expect(siteLinkClickFromEvent(click(a, { button: 1 }))?.alt).toBe(true)
  })

  it('honours the sandbox opt-outs', () => {
    const tab = anchor('<a href="https://example.com" data-nexow-open="tab">x</a>')
    expect(siteLinkClickFromEvent(click(tab))?.alt).toBe(true)

    // …including one declared on an ancestor rather than the anchor itself.
    const own = anchor('<div data-nexow-no-embed><a href="https://example.com">x</a></div>')
    expect(siteLinkClickFromEvent(click(own))).toBeNull()
  })

  it('ignores a click that is not a link, or that someone nearer already took', () => {
    const plain = document.createElement('button')
    document.body.append(plain)
    expect(siteLinkClickFromEvent(click(plain))).toBeNull()

    const a = anchor('<a href="https://example.com">x</a>')
    const taken = click(a)
    taken.preventDefault()
    expect(siteLinkClickFromEvent(taken)).toBeNull()

    // Right-click is the context menu, not a link click.
    expect(siteLinkClickFromEvent(click(a, { button: 2 }))).toBeNull()

    expect(siteLinkClickFromEvent(click(anchor('<a href="  ">x</a>')))).toBeNull()
  })

  it('clamps a rect that starts off-screen to the viewport', () => {
    // A long link in a transcript scrolled halfway out of view: the flyer must not
    // launch from above the fold.
    const a = anchor('<a href="https://example.com">x</a>', { left: -30, top: -12, width: 200, height: 40 })
    expect(siteLinkClickFromEvent(click(a))?.rect).toMatchObject({ x: 0, y: 0 })
  })
})
