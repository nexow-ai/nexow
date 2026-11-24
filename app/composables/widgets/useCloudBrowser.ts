// One widget's cloud browser: a Browserbase Chrome streamed into the widget, opened
// through /api/embeds/web/remote-browser and handed back through …/release.
//
// What the server remembers for the widget (server/utils/webBrowserMemory.ts) makes
// this feel like the widget's own browser rather than a fresh one each time: its
// cookies and sign-ins live in the widget's Browserbase context, it reopens on the
// page it was last on, and a site that needs the residential proxy starts on it. All
// of that is keyed server-side by the widget id sent here. Nothing about the session
// is kept in the browser beyond what is on screen.
//
// Lifetime. A session is billed while it runs — and every website widget runs in one —
// so a browser is held only while someone could be using it:
//   - one widget holds at most one — opening again releases the old one first;
//   - it is released on close, on unmount and when the widget is pointed elsewhere,
//     with `keepalive` so the release survives the tab closing — and on `pagehide`,
//     which is the only teardown a closed tab or a reload ever runs;
//   - a widget off screen (another screen, scrolled away, a hidden tab: `visible`)
//     lets go after CLOUD_BROWSER_OFFSCREEN_MS and reopens — same page, same sign-ins,
//     through `reopen` — the moment it is back;
//   - a widget nobody has touched for CLOUD_BROWSER_IDLE_MS is paused, and only a
//     click resumes it: an open screen left overnight does not bill all night;
//   - a visible widget is renewed shortly before its session times out (the server
//     resumes the same page with the same sign-ins), so "unlimited" really is.
//
// Tabs. A link that opens a new tab becomes a widget of its own on the SAME browser
// (cloudBrowserRegistry's groups). Widgets of one group open one at a time: the first
// starts the session, the rest join it — each showing its own tab — and "release" is
// per widget: the session itself is handed back with the last one, naming every tab.

import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { EmbedRouteError, isPlanRefusal, isUnconfigured, postEmbedJson } from '~/widgets/webEmbedRoutes'
import { groupOf, groupOpening, liveByGroup, pendingJoin, type LiveGroupSession } from '~/widgets/cloudBrowserRegistry'

export interface CloudBrowserKey {
  apiKey: string
  projectId?: string
}

export interface CloudBrowserOptions {
  /** The page to open: the widget's own URL. */
  url: () => string | null
  /** The widget the browser belongs to; null opens a forgetful session. */
  widgetId: () => string | null | undefined
  /** The viewport to ask for, read at the moment of opening. */
  viewport: () => { width: number; height: number }
  /** The user's own Browserbase key, when they have connected one. */
  ownKey: () => CloudBrowserKey | null
  /** Whether the widget is on screen in a foregrounded tab (useInViewport). */
  visible: Ref<boolean>
  /** Open again through the widget's own gates and outcome handling — renewal and
   *  coming back on screen go through here, so a failure there shows like any other. */
  reopen: () => Promise<unknown>
}

export type CloudBrowserOutcome = 'ok' | 'plan' | 'unconfigured' | 'failed' | 'superseded'

interface RemoteBrowserResponse {
  viewerUrl?: string
  sessionId?: string
  pageId?: string
  expiresAt?: string
  proxied?: boolean
  resumed?: boolean
}

/** One tab of the running session (server/api/embeds/web/pages.post.ts). */
export interface CloudBrowserPage {
  id: string
  url: string | null
  title: string | null
  viewerUrl: string
}

/** Renew this long before the session's own timeout. */
export const CLOUD_BROWSER_RENEW_LEAD_MS = 90_000
/** Never schedule a renewal sooner than this, whatever expiresAt says. */
const MIN_RENEW_DELAY_MS = 30_000
/** How long a widget may be off screen before its browser is handed back. Long enough
 *  that flicking to another screen and back doesn't cost a reopen. */
export const CLOUD_BROWSER_OFFSCREEN_MS = 60_000
/** No interaction for this long pauses the browser until a click resumes it. */
export const CLOUD_BROWSER_IDLE_MS = 15 * 60_000

export function useCloudBrowser(opts: CloudBrowserOptions) {
  /** The live view to put in the iframe; empty while closed or opening. */
  const viewerUrl = ref('')
  const loading = ref(false)
  /** Why the last open failed, in words the panel can show. */
  const error = ref<string | null>(null)
  /** The deployment has no cloud browser of its own (503): only the user's own
   *  Browserbase key can open one. */
  const needsOwnKey = ref(false)
  /** The open session went out through the residential proxy. */
  const proxied = ref(false)
  /** The open session came back on the page the widget was last on. */
  const resumed = ref(false)
  /** Handed back for want of use: shown as paused, resumed only by a click. */
  const paused = ref(false)

  let sessionId = ''
  /** The tab this widget shows in that session. */
  let pageId = ''
  let renewTimer: ReturnType<typeof setTimeout> | null = null
  let offscreenTimer: ReturnType<typeof setTimeout> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  /** Handed back while off screen: reopen as soon as the widget is visible again. */
  let lapsed = false
  /** Bumped by every open and close, so a slow answer for an earlier request can
   *  never paint over a later one (or reopen a browser the widget already closed). */
  let generation = 0

  function keyBody(): Record<string, unknown> {
    const key = opts.ownKey()
    return key ? { browserbase: { apiKey: key.apiKey, projectId: key.projectId } } : {}
  }

  function clearRenewal(): void {
    if (renewTimer) clearTimeout(renewTimer)
    renewTimer = null
  }

  function clearTimers(): void {
    clearRenewal()
    if (offscreenTimer) clearTimeout(offscreenTimer)
    if (idleTimer) clearTimeout(idleTimer)
    offscreenTimer = null
    idleTimer = null
  }

  function armOffscreen(): void {
    if (offscreenTimer || !sessionId) return
    offscreenTimer = setTimeout(() => {
      offscreenTimer = null
      if (!opts.visible.value) void lapse()
    }, CLOUD_BROWSER_OFFSCREEN_MS)
  }

  /** The user did something with the browser (or the Copilot did on their behalf):
   *  push the idle pause back. */
  function touch(): void {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (!sessionId) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      paused.value = true
      void lapse()
    }, CLOUD_BROWSER_IDLE_MS)
  }

  /** Hand the browser back but keep the widget's place: what is on screen goes, the
   *  next `reopen` resumes the same page with the same sign-ins. */
  async function lapse(): Promise<void> {
    if (!sessionId && !loading.value) return
    generation++
    viewerUrl.value = ''
    loading.value = false
    lapsed = true
    clearTimers()
    await release()
  }

  /** This widget's group and its running session, when it is the one we hold. */
  function liveMine(): { group: string, live: LiveGroupSession } | null {
    const id = opts.widgetId()
    if (!id || !sessionId) return null
    const group = groupOf(id)
    const live = liveByGroup.get(group)
    return live && live.sessionId === sessionId ? { group, live } : null
  }

  /**
   * The browser went away under us — release nothing. `'session'`: the whole browser
   * ended, for every widget of the group. `'tab'`: only this widget's tab was closed
   * (the page closed itself); the rest of the group carries on.
   */
  function ended(what: 'session' | 'tab' = 'session'): void {
    const mine = liveMine()
    if (mine && what === 'session') liveByGroup.delete(mine.group)
    // Its tab stays named in `pages`: rejoining asks for it, and the server opens a new
    // tab at the widget's page when it is gone.
    if (mine && what === 'tab') mine.live.holders.delete(opts.widgetId()!)
    generation++
    clearTimers()
    sessionId = ''
    pageId = ''
    viewerUrl.value = ''
    loading.value = false
    // Off screen, it comes back the moment it is looked at; on screen, the caller decides.
    lapsed = true
  }

  /** The tabs of the running session; null once it has ended, undefined when unknown. */
  async function pages(): Promise<CloudBrowserPage[] | null | undefined> {
    if (!sessionId) return undefined
    try {
      return (await postEmbedJson<{ pages?: CloudBrowserPage[] }>('/api/embeds/web/pages', { sessionId, ...keyBody() })).pages ?? []
    } catch (err) {
      return err instanceof EmbedRouteError && err.status === 410 ? null : undefined
    }
  }

  /** Paused → running again: the click that says someone is here. */
  async function resume(): Promise<void> {
    paused.value = false
    lapsed = false
    await opts.reopen()
  }

  function scheduleRenewal(expiresAt: string | undefined): void {
    clearRenewal()
    const at = expiresAt ? Date.parse(expiresAt) : Number.NaN
    if (!Number.isFinite(at)) return
    const delay = Math.max(MIN_RENEW_DELAY_MS, at - Date.now() - CLOUD_BROWSER_RENEW_LEAD_MS)
    renewTimer = setTimeout(() => void renew(), delay)
  }

  /**
   * Hand the session back. Best effort by design: this runs during teardown, where
   * there is nothing the user could do about a failure and the session's own timeout
   * is the backstop.
   */
  async function release(): Promise<void> {
    clearRenewal()
    const mine = liveMine()
    const id = sessionId
    const page = pageId
    sessionId = ''
    pageId = ''
    const widgetId = opts.widgetId()
    if (mine && widgetId) {
      mine.live.holders.delete(widgetId)
      // The rest of the group still uses this browser: let go of it, nothing more.
      if (mine.live.holders.size) return
      liveByGroup.delete(mine.group)
      await releaseId(id, [...mine.live.pages].map(([w, p]) => ({ widgetId: w, pageId: p })))
      return
    }
    await releaseId(id, widgetId && page ? [{ widgetId, pageId: page }] : [])
  }

  async function releaseId(id: string, pages: Array<{ widgetId: string, pageId: string }> = []): Promise<void> {
    if (!id || typeof fetch !== 'function') return
    try {
      await postEmbedJson<{ released: boolean }>(
        '/api/embeds/web/release',
        {
          sessionId: id,
          ...(opts.widgetId() ? { widgetId: opts.widgetId() } : {}),
          ...(pages.length ? { pages } : {}),
          ...keyBody()
        },
        { keepalive: true }
      )
    } catch {
      // See above.
    }
  }

  /** Open (or reopen) the widget's cloud browser. Resolves with what happened. */
  async function open(): Promise<CloudBrowserOutcome> {
    const url = opts.url()
    if (!url) return 'failed'
    const mine = ++generation
    lapsed = false
    paused.value = false
    clearTimers()
    // The old viewer goes first: a released session paints a disconnect notice, and
    // a stale "disconnected" frame is worse to look at than the loading state.
    viewerUrl.value = ''
    await release()
    if (mine !== generation) return 'superseded'
    loading.value = true
    error.value = null
    const widgetId = opts.widgetId()
    const group = widgetId ? groupOf(widgetId) : null
    let creator = false
    let finishCreating = () => {}
    let joinedLive: LiveGroupSession | undefined
    try {
      if (typeof fetch !== 'function') throw new Error('Cloud browser is unavailable')
      // One open per group at a time: the first starts the browser, the rest join it.
      while (group && groupOpening.has(group)) await groupOpening.get(group)
      if (mine !== generation) return 'superseded'
      const pending = widgetId ? pendingJoin.get(widgetId) : undefined
      const live = group ? liveByGroup.get(group) : undefined
      const knownPage = live && widgetId ? live.pages.get(widgetId) : undefined
      const join = pending
        ? { sessionId: pending.sessionId, pageId: pending.pageId }
        : live ? { sessionId: live.sessionId, ...(knownPage ? { pageId: knownPage } : {}) } : null
      if (group && !join) {
        creator = true
        groupOpening.set(group, new Promise<void>((resolve) => { finishCreating = resolve }))
      }
      if (join && live) {
        joinedLive = live
        live.joining++
      }
      const res = await postEmbedJson<RemoteBrowserResponse>('/api/embeds/web/remote-browser', {
        url,
        ...(widgetId ? { widgetId } : {}),
        ...(pending ? { parentWidgetId: pending.parentWidgetId } : {}),
        ...(join ? { join } : {}),
        viewport: opts.viewport(),
        ...keyBody()
      })
      if (widgetId) pendingJoin.delete(widgetId)
      if (mine !== generation) {
        // Closed or reopened while this was in flight: this session is nobody's —
        // unless it is the group's running one, which the others are using.
        // Released by its own id: `sessionId` may already name the newer one.
        if (!join || res.sessionId !== join.sessionId) await releaseId(res.sessionId ?? '')
        return 'superseded'
      }
      if (!res.viewerUrl) throw new Error('Cloud browser returned an empty viewer URL')
      needsOwnKey.value = false
      viewerUrl.value = res.viewerUrl
      sessionId = res.sessionId ?? ''
      pageId = res.pageId ?? ''
      if (group && widgetId && sessionId) {
        let entry = liveByGroup.get(group)
        if (!entry || entry.sessionId !== sessionId) {
          entry = { sessionId, pages: new Map(), holders: new Set(), joining: 0 }
          liveByGroup.set(group, entry)
        }
        if (pageId) entry.pages.set(widgetId, pageId)
        entry.holders.add(widgetId)
      }
      proxied.value = res.proxied === true
      resumed.value = res.resumed === true
      scheduleRenewal(res.expiresAt)
      touch()
      if (!opts.visible.value) armOffscreen()
      return 'ok'
    } catch (err) {
      if (mine !== generation) return 'superseded'
      if (isPlanRefusal(err)) return 'plan'
      if (isUnconfigured(err)) {
        needsOwnKey.value = true
        error.value = err instanceof Error ? err.message : String(err)
        return 'unconfigured'
      }
      error.value = err instanceof Error ? err.message : String(err)
      return 'failed'
    } finally {
      if (joinedLive) joinedLive.joining--
      if (creator && group) {
        groupOpening.delete(group)
        finishCreating()
      }
      if (mine === generation) loading.value = false
    }
  }

  /** Close the browser and forget it: the widget is going back to its iframe, or
   *  pointing somewhere new. */
  async function close(): Promise<void> {
    generation++
    lapsed = false
    paused.value = false
    clearTimers()
    viewerUrl.value = ''
    loading.value = false
    error.value = null
    proxied.value = false
    resumed.value = false
    await release()
  }

  /** Clear a failure (and the no-own-key state) without touching a live session. */
  function reset(): void {
    error.value = null
    needsOwnKey.value = false
  }

  async function renew(): Promise<void> {
    renewTimer = null
    if (!viewerUrl.value) return
    // Nobody is looking: hand it back now (which also records the page it is on)
    // rather than buy a fresh browser for a widget off screen.
    if (!opts.visible.value) {
      await lapse()
      return
    }
    // A session can't be extended, so renewing ends it for the WHOLE group (the others'
    // live views say so and they rejoin) and this widget opens the next one.
    liveMine()?.live.holders.clear()
    await release()
    await opts.reopen()
  }

  const stopVisible = watch(opts.visible, (visible) => {
    if (!visible) {
      armOffscreen()
      return
    }
    if (offscreenTimer) clearTimeout(offscreenTimer)
    offscreenTimer = null
    if (lapsed && !paused.value) {
      lapsed = false
      void opts.reopen()
    }
  })

  // The one teardown a closed tab, a reload or a navigation away actually runs: Vue's
  // unmount hooks never fire for those. `keepalive` carries the release past it, and a
  // page restored from the back-forward cache reopens through `visible` like any return.
  function onPageHide(): void {
    if (sessionId) void lapse()
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide)

  onBeforeUnmount(() => {
    stopVisible()
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide)
    generation++
    lapsed = false
    clearTimers()
    void release()
  })

  return {
    viewerUrl, loading, error, needsOwnKey, proxied, resumed, paused, open, close, release, reset, touch, resume, ended,
    pages,
    /** The live session id ('' when none) and the key body — for whoever drives the page. */
    currentSessionId: () => sessionId,
    /** The tab this widget shows ('' when unknown). */
    currentPageId: () => pageId,
    keyBody
  }
}
