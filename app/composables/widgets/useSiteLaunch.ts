// What happens when someone clicks a link inside a widget.
//
// The sandbox reports the click (sandbox.ts → 'site:open' → useWidgetBridge), and
// everything between "a link was clicked" and "a website is on the canvas" is
// decided here: what the href means, whether this account may open it, whether it
// is already open, whether the site can even be framed, where the new box goes,
// and the flight that connects the two.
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

/** Websites one screen may accumulate from link clicks before we start refusing.
 *  The click is the user's, but the LINK COUNT is not — a feed widget can put
 *  thirty of them on screen, and every website widget is a live third-party
 *  iframe. Hand-built web widgets are not counted; only these. */
const MAX_PER_SCREEN = 8
/** Ignore a repeat click on the same widget inside this window. */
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

  /** Bring a box into view. No widget-box scroll helper existed before this — on a
   *  phone the canvas reflows to a tall stack and a new box can land far below. */
  async function scrollBoxIntoView(widgetId: string, behavior: ScrollBehavior): Promise<void> {
    const el = boxEl(widgetId)
    if (!el) return
    if (rectInViewport(toFlyRect(el.getBoundingClientRect()), 24)) return
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior })
  }

  function boxRadius(el: HTMLElement): number {
    const shell = el.firstElementChild ?? el
    const parsed = Number.parseFloat(getComputedStyle(shell).borderTopLeftRadius)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 12
  }

  /** Ask the server whether the site tolerates being framed. The answer decides
   *  live-embed vs preview card; a failure is treated as "embeddable", so a flaky
   *  check degrades to today's behaviour rather than to a card. */
  async function isEmbeddable(url: string): Promise<boolean> {
    if (!import.meta.client || typeof fetch !== 'function') return true
    try {
      const res = await fetch('/api/embeds/web/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url })
      })
      if (!res.ok) return true
      const check = await res.json() as { embeddable?: boolean }
      return check.embeddable !== false
    } catch {
      return true
    }
  }

  async function openFromWidget(p: SiteOpenRequest & { sourceWidgetId: string }): Promise<void> {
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
    if (now - (lastClickAt.get(p.sourceWidgetId) ?? 0) < DEBOUNCE_MS) return
    lastClickAt.set(p.sourceWidgetId, now)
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
      // 7. Start the flight NOW, over the link, and preflight underneath it — the
      //    commit phase is exactly long enough to hide this round trip.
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

      const embeddable = await isEmbeddable(intent.url)

      // 8. Create. Null means locked, gone, or too full to fit without resizing
      //    something the user placed by hand.
      const id = await dashboards.addSiteWidget({
        url: intent.url,
        title: embedWidgetTitle(intent.url),
        near: p.sourceWidgetId,
        mode: embeddable ? 'embed' : 'preview'
      }, active.id)
      if (!id) {
        handle?.abort()
        notify({ level: 'warn', title: t('widget.site.noRoom'), force: true })
        return
      }
      createdId = id
      openedByKey.set(intent.key, { dashboardId: active.id, widgetId: id })
      // Spend the free taste only once the widget really exists, and only when it
      // will actually need it — a preview card never calls ctx.embed.web.
      if (!entitled && embeddable) quota.grant(id)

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

  function flyerProps(url: string, p: SiteOpenRequest) {
    return {
      from: { x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h } satisfies FlyRect,
      label: p.text,
      host: siteHost(url),
      iconUrl: faviconUrl(url)
    }
  }

  return { openFromWidget }
}
