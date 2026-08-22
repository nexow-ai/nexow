// What happens when someone clicks a link inside a widget — or inside the copilot.
//
// The sandbox reports the widget case (sandbox.ts → 'site:open' → useWidgetBridge)
// and siteLinkClick.ts reconstructs the host-DOM case from a real MouseEvent, but
// both arrive here as the same request, and everything between "a link was
// clicked" and "a website is on the canvas" is decided in one place: what the href
// means, whether this account may open it, whether it is already open, whether the
// site can even be framed, where the new box goes, and the flight that connects
// the two. A link the copilot found and a link a widget rendered must behave
// identically — same setting, same modifier escape, same dedupe, same paywall.
//
// Ordering is the whole design. Nothing is created until every refusal has had its
// chance, so a refused click leaves no widget, no record, no undo step and no
// canvas slot behind. And creation happens BEFORE the morph rather than after,
// because the destination rect cannot be predicted: nextSlotGeometry is not pure
// (its make-room branch mutates), and on a phone the canvas reflows so fractions
// are not where the box lands at all. Measuring the real DOM is the only thing
// correct in both modes — and it means the page is already loading while the card
// is still in the air.

import { getCurrentInstance } from 'vue'
import { classifySiteLink, canonicalSiteUrl } from '~/utils/dashboard/siteLink'
import { siteLinkClickFromEvent, type SiteLinkClick } from '~/utils/dashboard/siteLinkClick'
import { embedWidgetTitle } from '~/utils/dashboard/embedWidget'
import { siteHost, faviconUrl } from '~/utils/dashboard/embedTarget'
import { markLanding, clearLanding, markSettling } from '~/composables/widgets/useLayoutChoreography'
import { useSiteFly } from '~/composables/motion/useSiteFly'
import {
  prefersReducedMotion,
  rectInViewport,
  toFlyRect,
  waitForStableRect,
  type FlyRect
} from '~/utils/motion/flight'
import { notify } from '~/utils/notify'
import type { SiteOpenRequest } from '~/composables/widgets/useWidgetBridge'

/** Either kind of click: a sandbox's `site:open` report, or a host-DOM one that
 *  also carries how the link was painted. */
type LaunchRequest = SiteOpenRequest & Partial<Pick<SiteLinkClick, 'style'>>

/** Websites one screen may accumulate from link clicks before we start refusing.
 *  The click is the user's, but the LINK COUNT is not — a feed widget can put
 *  thirty of them on screen, and every website widget is a live third-party
 *  iframe. Hand-built web widgets are not counted; only these. */
const MAX_PER_SCREEN = 8
/** Ignore a repeat click from the same source inside this window. A widget's
 *  source is the widget; a transcript link's is the link itself, so a stutter is
 *  still swallowed while two different links clicked in quick succession are not. */
const DEBOUNCE_MS = 250

/** Sites opened this session, so a second click finds the first widget even when
 *  its runtime is unmounted (off-screen, tiled, edit mode). Module-scoped: the
 *  live useWidgetEmbeds map covers mounted widgets, this covers the rest. */
const openedByKey = new Map<string, { dashboardId: string; widgetId: string }>()
/** Canonical keys with a flight in progress — swallows the double-click. */
const inFlight = new Set<string>()
const lastClickAt = new Map<string, number>()

/** Test seam: the module-level ledgers outlive a component, so a suite that
 *  launches twice would otherwise see the first run's state. */
export function __resetSiteLaunch(): void {
  openedByKey.clear()
  inFlight.clear()
  lastClickAt.clear()
}

export function useSiteLaunch() {
  const dashboards = useDashboards()
  const embeds = useWidgetEmbeds()
  const webAccess = useWebEmbedAccess()
  const quota = useSiteLaunchQuota()
  const fly = useSiteFly()
  const linkOpensWidget = useLinkOpensWidget()
  // Instance-safe translator, the useWebEmbedAccess pattern: vue-i18n's useI18n()
  // throws outside a setup function, and the click that drives this arrives from a
  // postMessage handler. The app has no component-local messages, so the global
  // scope is identical either way.
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t

  function openInTab(href: string): void {
    if (import.meta.client) window.open(href, '_blank', 'noopener,noreferrer')
  }

  /** The widget already showing `key` on a screen in this workspace, if any. */
  function findOpenSite(key: string): { dashboardId: string; widgetId: string } | null {
    const screens = dashboards.dashboards.value
    const alive = (widgetId: string) => screens.find((d) => d.widgets.some((w) => w.id === widgetId))

    // Live runtimes first: this also catches AI-written widgets that built their
    // URL at runtime, which no amount of code inspection would find.
    for (const [widgetId, url] of Object.entries(embeds.embeds.value)) {
      if (canonicalSiteUrl(url)?.key !== key) continue
      const d = alive(widgetId)
      if (d) return { dashboardId: d.id, widgetId }
    }

    const remembered = openedByKey.get(key)
    if (remembered) {
      const d = alive(remembered.widgetId)
      if (d) return { dashboardId: d.id, widgetId: remembered.widgetId }
      openedByKey.delete(key)
    }
    return null
  }

  function countLaunched(dashboardId: string): number {
    let n = 0
    for (const { dashboardId: id } of openedByKey.values()) if (id === dashboardId) n++
    return n
  }

  function boxEl(widgetId: string): HTMLElement | null {
    return import.meta.client
      ? document.querySelector<HTMLElement>(`[data-widget-id="${CSS.escape(widgetId)}"]`)
      : null
  }

  /** Scroll offset that centres `[boxStart, boxStart + boxSize]` inside a scroll
   *  port, or leaves the offset alone when it is already fully visible. */
  function axisScroll(
    current: number,
    boxStart: number,
    boxSize: number,
    portStart: number,
    portSize: number
  ): number {
    const offset = boxStart - portStart
    if (offset >= 0 && offset + boxSize <= portSize) return current
    return current + offset - (portSize - boxSize) / 2
  }

  /** Bring a box into view. No widget-box scroll helper existed before this — on a
   *  phone the canvas reflows to a tall stack and a new box can land far below,
   *  and on a scrollable screen a new box lands past the fold on purpose.
   *
   *  Scrolls the CANVAS by hand rather than calling `el.scrollIntoView`, which
   *  walks EVERY scrollable ancestor and centres the box in each one. `<main>` in
   *  AppWorkspace is such an ancestor — `overflow-hidden` around a track that is
   *  `wsCount * 100%` tall — so centring there shunts the whole app up by a few
   *  hundred pixels, leaving dead space under the canvas that nothing scrolls
   *  back: the workspace slide is transform-driven and never touches scrollTop.
   *  PromptChat sidesteps the same trap for chat bubbles. */
  async function scrollBoxIntoView(widgetId: string, behavior: ScrollBehavior): Promise<void> {
    const el = boxEl(widgetId)
    if (!el) return
    if (rectInViewport(toFlyRect(el.getBoundingClientRect()), 24)) return
    const scroller = el.closest<HTMLElement>('[data-nexow-dashboard-canvas]')
    if (!scroller) return
    const box = el.getBoundingClientRect()
    const port = scroller.getBoundingClientRect()
    // Out-of-range values are clamped by the browser, so a screen with only one
    // scroll axis enabled simply stays put on the other.
    scroller.scrollTo({
      top: axisScroll(scroller.scrollTop, box.top, box.height, port.top, port.height),
      left: axisScroll(scroller.scrollLeft, box.left, box.width, port.left, port.width),
      behavior
    })
  }

  function boxRadius(el: HTMLElement): number {
    const shell = el.firstElementChild ?? el
    const parsed = Number.parseFloat(getComputedStyle(shell).borderTopLeftRadius)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 12
  }

  /**
   * The whole decision table, for a link from anywhere.
   *
   * `sourceKey` is the debounce identity (a widget id, or the link itself) and
   * `near` the widget the new box should land beside — a copilot answer has no
   * such parent, so it simply omits it and takes the next free slot.
   */
  async function launch(p: LaunchRequest & { sourceKey: string; near?: string }): Promise<void> {
    if (!import.meta.client) return

    // 1. What does this href even mean? App routes and mailto:/http: never reach
    //    the embed layer — pointing a WEB_SANDBOX frame at our own origin is a
    //    privilege escalation, not a footgun (see ~/widgets/embedMedia).
    const intent = classifySiteLink(p.href, window.location.origin)
    if (intent.kind === 'ignore') return
    if (intent.kind === 'app') {
      await navigateTo(intent.path)
      return
    }
    if (intent.kind === 'external') {
      openInTab(intent.href)
      return
    }

    // 2. Turned off, or the user asked for a real tab (⌘/Ctrl/Shift/middle-click,
    //    or a card's own "Open site" button).
    if (p.alt || !linkOpensWidget.value) {
      openInTab(intent.url)
      return
    }

    // 3. A stuttered click is one click.
    const now = Date.now()
    if (now - (lastClickAt.get(p.sourceKey) ?? 0) < DEBOUNCE_MS) return
    lastClickAt.set(p.sourceKey, now)
    if (inFlight.has(intent.key)) return

    // 4. One widget per URL: fly to the one that exists instead of making another.
    const existing = findOpenSite(intent.key)
    if (existing) {
      dashboards.focusWidget(existing.dashboardId, existing.widgetId)
      await nextTick()
      await scrollBoxIntoView(existing.widgetId, 'smooth')
      const el = boxEl(existing.widgetId)
      if (el && !prefersReducedMotion()) {
        const handle = fly.launch({ ...flyerProps(intent.url, p), mode: 'focus', onComplete: () => {} })
        const rect = await waitForStableRect(el)
        if (rect) handle.resolve(toFlyRect(rect), boxRadius(el))
        else handle.abort()
      } else {
        notify({ level: 'info', title: t('widget.site.alreadyOpen', { host: siteHost(intent.url) }), force: true })
      }
      return
    }

    const active = dashboards.activeDashboard.value
    if (!active) return

    // 5. Bound the damage a link-dense widget can do.
    if (countLaunched(active.id) >= MAX_PER_SCREEN) {
      notify({ level: 'warn', title: t('widget.site.tooMany'), force: true })
      return
    }

    // 6. The paywall — checked HERE, before anything is written. The render-time
    //    gate in useWidgetBridge stays authoritative, but reaching it would mean
    //    spending an undo step and a canvas slot on a box that only says "upgrade".
    const entitled = webAccess.allows('insert')
    if (!entitled && quota.remaining() <= 0) {
      notify({
        level: 'info',
        kind: 'promo',
        title: t('widget.site.lockedTitle', { tier: webAccess.planName('insert') }),
        description: t('widget.site.lockedBody'),
        force: true,
        actions: [{ label: t('widget.site.seePlans'), onClick: () => webAccess.promptUpgrade() }]
      })
      return
    }

    inFlight.add(intent.key)
    let createdId: string | null = null
    try {
      // 7. Start the flight NOW, over the link, and build underneath it.
      const reduced = prefersReducedMotion()
      const handle = reduced
        ? null
        : fly.launch({
          ...flyerProps(intent.url, p),
          mode: 'open',
          onComplete: () => {
            if (!createdId) return
            clearLanding(createdId)
            markSettling(createdId)
          }
        })

      // 8. Create — always a REAL web embed, never a card about one.
      //
      //    This used to preflight /api/embeds/web/check here and land a static
      //    preview card ("<host> doesn't allow being shown inside another page")
      //    for anything that refuses to be framed. That was a dead end: the card
      //    never calls ctx.embed.web, so it never reached the rest of the embed
      //    ladder — the server-rendered preview and the Browserbase remote
      //    browser exist precisely for pages a plain iframe can't show, and a
      //    blocked site is exactly when they are worth having. The widget's own
      //    blocked panel (MediaEmbed) offers them, plus "Open original", so the
      //    card's only working action survives too. See docs/web-embeds.md.
      //
      //    Null means the screen won't take a widget at all — locked, or gone.
      //    A full canvas is NOT one of the reasons: the store grows a scrollable
      //    screen to fit the box, and splits the largest widget on one that can't
      //    scroll. Refusing a click the user made because the geometry was tight
      //    was the wrong trade — the link is what they asked for, and the layout
      //    is theirs to rearrange (or undo) afterwards.
      const id = await dashboards.addSiteWidget({
        url: intent.url,
        title: embedWidgetTitle(intent.url),
        near: p.near
      }, active.id)
      if (!id) {
        handle?.abort()
        notify({ level: 'warn', title: t('widget.site.screenLocked'), force: true })
        return
      }
      createdId = id
      openedByKey.set(intent.key, { dashboardId: active.id, widgetId: id })
      // Spend the free taste only once the widget really exists. Every launch is
      // an embed now, blocked or not — the blocked panel IS the web-embed feature,
      // and reaching it means clearing the same gate.
      if (!entitled) quota.grant(id)

      // 9. Hide it in the SAME tick as the push, so its first render already
      //    carries the mark and the site never flashes into place mid-flight.
      if (!reduced) markLanding(id)

      await nextTick()
      await scrollBoxIntoView(id, reduced ? 'auto' : 'smooth')

      if (reduced || !handle) {
        // The flyer is the only thing that says where the widget went, so under
        // reduced motion the toast has to do that job instead.
        markSettling(id)
        notify({ level: 'success', title: t('widget.site.opened', { host: siteHost(intent.url) }), force: true })
        return
      }

      // 10. Measure the real box — after the scroll has settled, not before.
      const el = boxEl(id)
      const rect = el ? await waitForStableRect(el) : null
      if (!el || !rect) {
        handle.abort()
        clearLanding(id)
        markSettling(id)
        return
      }
      handle.resolve(toFlyRect(rect), boxRadius(el))
    } finally {
      inFlight.delete(intent.key)
    }
  }

  function flyerProps(url: string, p: LaunchRequest) {
    return {
      from: { x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h } satisfies FlyRect,
      label: p.text,
      // Present for a link in our own DOM, absent for one inside a sandbox: the
      // flyer starts as the clicked link's twin when it can, and in its own type
      // when it can't (see FlyTextStyle).
      text: p.style ?? null,
      host: siteHost(url),
      iconUrl: faviconUrl(url)
    }
  }

  /** A link clicked inside a widget: the new box lands beside its parent. */
  function openFromWidget(p: SiteOpenRequest & { sourceWidgetId: string }): Promise<void> {
    return launch({ ...p, sourceKey: p.sourceWidgetId, near: p.sourceWidgetId })
  }

  /** A link clicked in the app's own DOM — a copilot answer, a search result row.
   *  Debounced per link rather than per source, since one transcript is the source
   *  of every link in it. */
  function openFromLink(p: LaunchRequest): Promise<void> {
    return launch({ ...p, sourceKey: `link:${p.href}` })
  }

  /**
   * Bind this to a container that renders links of ours (bubble phase, click AND
   * auxclick) and every link inside it opens on the canvas.
   *
   * The classification runs HERE, synchronously, because preventDefault has to
   * happen before the first await or the browser has already left the app with it.
   * Only 'ignore' is handed back to the browser untouched — an in-page anchor is
   * the widget/tab UI idiom and must keep working.
   */
  function onLinkClick(e: MouseEvent): void {
    if (!import.meta.client) return
    const hit = siteLinkClickFromEvent(e)
    if (!hit) return
    // A modifier or middle click already means "open this somewhere else" to the
    // browser, and unlike inside a sandbox the anchor here is REAL — so let the
    // browser do it. Cancelling and calling window.open instead risks two tabs.
    if (hit.alt) return
    if (classifySiteLink(hit.href, window.location.origin).kind === 'ignore') return
    e.preventDefault()
    void openFromLink(hit)
  }

  return { openFromWidget, openFromLink, onLinkClick }
}
