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
// Lifetime. A session is billed while it runs, so:
//   - one widget holds at most one — opening again releases the old one first;
//   - it is released on close, on unmount and when the widget is pointed elsewhere,
//     with `keepalive` so the release survives the tab closing;
//   - a visible widget is renewed shortly before its session times out (the server
//     resumes the same page with the same sign-ins), so "unlimited" really is;
//   - a hidden tab is not renewed: at that point the session is released instead,
//     and reopened the moment the tab is looked at again. A forgotten background tab
//     never keeps a browser running past one session lifetime.

import { onBeforeUnmount, ref } from 'vue'
import { isPlanRefusal, isUnconfigured, postEmbedJson } from '~/widgets/webEmbedRoutes'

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
}

export type CloudBrowserOutcome = 'ok' | 'plan' | 'unconfigured' | 'failed' | 'superseded'

interface RemoteBrowserResponse {
  viewerUrl?: string
  sessionId?: string
  expiresAt?: string
  proxied?: boolean
  resumed?: boolean
}

/** Renew this long before the session's own timeout. */
export const CLOUD_BROWSER_RENEW_LEAD_MS = 90_000
/** Never schedule a renewal sooner than this, whatever expiresAt says. */
const MIN_RENEW_DELAY_MS = 30_000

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

  let sessionId = ''
  let renewTimer: ReturnType<typeof setTimeout> | null = null
  /** Released for a hidden tab: reopen as soon as the tab is visible again. */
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

  function scheduleRenewal(expiresAt: string | undefined): void {
    clearRenewal()
    const at = expiresAt ? Date.parse(expiresAt) : Number.NaN
    if (!Number.isFinite(at)) return
    const delay = Math.max(MIN_RENEW_DELAY_MS, at - Date.now() - CLOUD_BROWSER_RENEW_LEAD_MS)
    renewTimer = setTimeout(() => void renew(), delay)
  }

  function tabVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  /**
   * Hand the session back. Best effort by design: this runs during teardown, where
   * there is nothing the user could do about a failure and the session's own timeout
   * is the backstop.
   */
  async function release(): Promise<void> {
    clearRenewal()
    const id = sessionId
    sessionId = ''
    await releaseId(id)
  }

  async function releaseId(id: string): Promise<void> {
    if (!id || typeof fetch !== 'function') return
    try {
      await postEmbedJson<{ released: boolean }>(
        '/api/embeds/web/release',
        { sessionId: id, ...(opts.widgetId() ? { widgetId: opts.widgetId() } : {}), ...keyBody() },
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
    // The old viewer goes first: a released session paints a disconnect notice, and
    // a stale "disconnected" frame is worse to look at than the loading state.
    viewerUrl.value = ''
    await release()
    if (mine !== generation) return 'superseded'
    loading.value = true
    error.value = null
    try {
      if (typeof fetch !== 'function') throw new Error('Cloud browser is unavailable')
      const widgetId = opts.widgetId()
      const res = await postEmbedJson<RemoteBrowserResponse>('/api/embeds/web/remote-browser', {
        url,
        ...(widgetId ? { widgetId } : {}),
        viewport: opts.viewport(),
        ...keyBody()
      })
      if (mine !== generation) {
        // Closed or reopened while this was in flight: this session is nobody's.
        // Released by its own id: `sessionId` may already name the newer one.
        await releaseId(res.sessionId ?? '')
        return 'superseded'
      }
      if (!res.viewerUrl) throw new Error('Cloud browser returned an empty viewer URL')
      needsOwnKey.value = false
      viewerUrl.value = res.viewerUrl
      sessionId = res.sessionId ?? ''
      proxied.value = res.proxied === true
      resumed.value = res.resumed === true
      scheduleRenewal(res.expiresAt)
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
      if (mine === generation) loading.value = false
    }
  }

  /** Close the browser and forget it: the widget is going back to its iframe, or
   *  pointing somewhere new. */
  async function close(): Promise<void> {
    generation++
    lapsed = false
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
    if (tabVisible()) {
      await open()
      return
    }
    // Nobody is looking: hand it back now (which also records the page it is on)
    // rather than keep a browser running for a tab in the background.
    generation++
    viewerUrl.value = ''
    lapsed = true
    await release()
  }

  function onVisibility(): void {
    if (lapsed && tabVisible()) void open()
  }

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    generation++
    lapsed = false
    void release()
  })

  return {
    viewerUrl, loading, error, needsOwnKey, proxied, resumed, open, close, release, reset,
    /** The live session id ('' when none) and the key body — for whoever drives the page. */
    currentSessionId: () => sessionId,
    keyBody
  }
}
