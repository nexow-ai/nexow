// Tabs → widgets for a widget's cloud browser (MediaEmbed): a link that opens a new tab
// in the live view becomes a widget beside this one, showing that tab of the same
// browser, and a popup tab that closes itself soon after takes its widget with it.
import type { Ref } from 'vue'
import { groupOf, groupOpening, liveByGroup, pendingJoin, setGroup, spawnedAt } from '~/widgets/cloudBrowserRegistry'
import type { CloudBrowserPage, useCloudBrowser } from '~/composables/widgets/useCloudBrowser'
import { finderEntries } from '~/widgets/widgetFinder'
import { postEmbedJson } from '~/widgets/webEmbedRoutes'

/** A tab that closes itself this soon after it became a widget was a popup (an OAuth
 *  sign-in, say): its widget goes with it. */
const POPUP_TAB_MS = 2 * 60_000
/** At most this many widgets from one browser's tabs: a page that spews popups must not
 *  bury the canvas. */
const MAX_TAB_WIDGETS = 8


export function useCloudTabWidgets(
  widgetId: () => string | null | undefined,
  remoteFrameEl: Ref<HTMLIFrameElement | null>,
  cloud: ReturnType<typeof useCloudBrowser>
) {
  const dashboards = useDashboards()

  /** Made from a tab within the popup window: its tab closing means it was a popup. */
  function isFreshTabWidget(id: string): boolean {
    const at = spawnedAt.get(id)
    return !!at && Date.now() - at < POPUP_TAB_MS
  }

  /** Close a widget that was made from a tab — its tab is gone — and take it out of the
   *  history (its sign-ins stay: the widget it was opened from still uses them). */
  async function dropTabWidget(widgetId: string): Promise<void> {
    spawnedAt.delete(widgetId)
    const at = finderEntries(dashboards.workspaces.value).find((e) => e.widgetId === widgetId)
    if (at) await dashboards.removeWidget(at.dashboardId, widgetId, { archive: false })
    void postEmbedJson('/api/embeds/web/sessions', { op: 'forget', widgetId, ...cloud.keyBody() }).catch(() => {})
  }

  // ---- tabs → widgets: a link that opens a new tab in the live view becomes a widget
  // beside this one, showing that tab of the same browser. A cross-origin frame says
  // nothing about what happens inside it, so while it has focus (someone is using it) the
  // session's tabs are polled, and a tab no widget shows is given one. ----
  const TAB_POLL_MS = 3000
  let tabPoll: ReturnType<typeof setInterval> | null = null
  /** Tabs this widget has already placed, or passed over. */
  const seenTabs = new Set<string>()

  function stopTabWatch(): void {
    if (tabPoll) clearInterval(tabPoll)
    tabPoll = null
  }

  function startTabWatch(): void {
    if (tabPoll || !widgetId()) return
    tabPoll = setInterval(() => void pollTabs(), TAB_POLL_MS)
    void pollTabs()
  }

  async function pollTabs(): Promise<void> {
    const frame = remoteFrameEl.value
    const id = widgetId()
    if (!frame || !id || document.activeElement !== frame) return stopTabWatch()
    const sessionId = cloud.currentSessionId()
    const group = groupOf(id)
    const live = liveByGroup.get(group)
    // An open in flight would show its own tab here before it is bound to its widget.
    if (!sessionId || !live || live.sessionId !== sessionId || live.joining > 0 || groupOpening.has(group)) return
    const tabs = await cloud.pages()
    if (!Array.isArray(tabs) || liveByGroup.get(group) !== live || live.joining > 0) return

    const open = new Set(tabs.map((p) => p.id))
    for (const [w, pageId] of live.pages) {
      if (w !== id && !open.has(pageId) && isFreshTabWidget(w)) void dropTabWidget(w)
    }
    const shown = new Set(live.pages.values())
    for (const tab of tabs) {
      if (shown.has(tab.id) || seenTabs.has(tab.id)) continue
      // about:blank (or a page the URL gate refuses) for now: asked again next round.
      if (!tab.url) continue
      seenTabs.add(tab.id)
      // ponytail: a fixed cap per browser; a per-screen budget if pages ever need more.
      if (live.pages.size > MAX_TAB_WIDGETS) continue
      void openTabWidget(tab, id, group)
    }
  }

  /** Give a tab a widget of its own, beside the one it was opened from. */
  async function openTabWidget(tab: CloudBrowserPage, openerId: string, group: string): Promise<void> {
    const live = liveByGroup.get(group)
    if (!live || !tab.url) return
    const childId = await dashboards.addSiteWidget({ url: tab.url, near: openerId })
    if (!childId) return
    setGroup(childId, group)
    live.pages.set(childId, tab.id)
    pendingJoin.set(childId, { sessionId: live.sessionId, pageId: tab.id, parentWidgetId: openerId })
    spawnedAt.set(childId, Date.now())
  }

  return { startTabWatch, stopTabWatch, dropTabWidget, isFreshTabWidget }
}
