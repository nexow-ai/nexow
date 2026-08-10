// What a link clicked in the HOST page looks like — a copilot answer, a web
// search result row, any markdown of ours that lands in a real DOM.
//
// The widget case already has an answer: a widget's sandbox intercepts its own
// clicks and posts 'site:open' up (~/widgets/sandbox.ts v17), and useSiteLaunch
// turns that report into a website widget. Host-rendered markdown has no sandbox
// to intercept anything, so the same report has to be reconstructed from a real
// MouseEvent — and it has to be reconstructed the SAME way, or a link would open
// on the canvas when a widget offered it and steal the tab when the copilot did.
//
// Nuxt-free and DOM-only, for the reason siteLink.ts is pure: the rules are the
// interesting part, and they should be testable without a canvas or a panel.

import { flyTextStyleOf, type FlyTextStyle } from '~/utils/motion/flight'
import type { SiteOpenRequest } from '~/composables/widgets/useWidgetBridge'

/** A host-page link click carries one thing a sandboxed one can't: how the link
 *  was actually painted, so the flyer can start as its exact twin. */
export type SiteLinkClick = SiteOpenRequest & { style: FlyTextStyle | null }

/** Opt-out: an anchor (or an ancestor) that owns its own click. */
const NO_EMBED_SELECTOR = '[data-nexow-no-embed]'
/** The sandbox's explicit "give me a real browser tab" marker, honoured here too. */
const OPEN_TAB_SELECTOR = '[data-nexow-open="tab"]'
/** How much link text the flyer will carry. */
const MAX_LABEL = 80

/**
 * The link this event landed on, in the shape the sandbox reports — or null when
 * the click was not a link click we may take over.
 *
 * Bubble phase semantics, same as the sandbox: a handler nearer the link that
 * already called preventDefault wins, so a component's own anchor behaviour is
 * never hijacked.
 */
export function siteLinkClickFromEvent(e: MouseEvent): SiteLinkClick | null {
  // Left and middle only. Right-click is the context menu, and the mouse's
  // back/forward buttons are not a link click at all.
  if (e.button !== 0 && e.button !== 1) return null
  if (e.defaultPrevented) return null

  const target = e.target as Element | null
  const a = target?.closest?.('a[href], area[href]') as HTMLElement | null
  if (!a || a.closest(NO_EMBED_SELECTOR)) return null

  // The RAW attribute, never the resolved `.href` IDL property: the browser has
  // already turned "/alice" into "https://<our-app>/alice" there, which destroys
  // the app-vs-site distinction classifySiteLink exists to make.
  const href = (a.getAttribute('href') ?? '').trim()
  if (!href) return null

  // The link's on-screen rect, clamped to the viewport — we morph a card out of
  // it, and a link wrapped across lines in a transcript that is scrolled halfway
  // out of view would otherwise launch the flyer from off-screen.
  const r = a.getBoundingClientRect()
  const vw = document.documentElement?.clientWidth || window.innerWidth || 0
  const vh = document.documentElement?.clientHeight || window.innerHeight || 0
  const x = Math.max(0, r.left)
  const y = Math.max(0, r.top)

  return {
    href,
    text: (a.textContent ?? '').trim().slice(0, MAX_LABEL),
    // The flyer starts as a copy of this link, in its own type, over its own
    // rect — so the first frame changes nothing on screen and what lifts off
    // reads as the link itself rather than a control we just invented.
    style: flyTextStyleOf(a),
    // Cmd/Ctrl/Shift or middle-click is the escape hatch to a real browser tab,
    // exactly as inside a widget.
    alt: e.button === 1 || !!(e.metaKey || e.ctrlKey || e.shiftKey) || !!a.closest(OPEN_TAB_SELECTOR),
    rect: {
      x,
      y,
      w: Math.max(8, Math.min(r.width, vw - x)),
      h: Math.max(8, Math.min(r.height, vh - y))
    }
  }
}
