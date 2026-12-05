// What every part of the Copilot's app deps shares: the composables (created once, lazily,
// inside the Nuxt context) and the tree helpers of useCopilotAppDeps.

import type { EffectScope } from 'vue'
import { watch } from 'vue'
import { useAuth } from '~/composables/account/useAuth'
import { useCollabScreens } from '~/composables/collab/useCollabScreens'
import type { AppStateSnapshot } from '~/copilot/appStateSummary'
import type { AppSurface, AppTree, AppTreeWidget, ScreenHit } from '~/copilot/appActions'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useScreenClose } from '~/composables/widgets/useScreenClose'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useCanvasBoxLayer } from '~/composables/widgets/useCanvasBoxLayer'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useDeepLinks } from '~/composables/ui-chrome/useDeepLinks'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'
import { useKwamiPanel } from '~/composables/ui-chrome/useKwamiPanel'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { useAccount } from '~/composables/ui-chrome/useAccount'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { useNotificationsPopup } from '~/composables/ui-chrome/useNotificationsPopup'
import { useMessagesPopup } from '~/composables/ui-chrome/useMessagesPopup'
import { useNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'
import { useHeaderChrome } from '~/composables/ui-chrome/useHeaderChrome'
import { useWorkspaceRail } from '~/composables/ui-chrome/useWorkspaceRail'
import { useToolbar } from '~/composables/ui-chrome/useToolbar'
import { useDockVisibility } from '~/composables/ui-chrome/useDock'
import { useAppearance } from '~/composables/settings/useAppearance'
import { useUiZoom } from '~/composables/settings/useUiZoom'
import { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useCommunityFriends } from '~/composables/community/useCommunityFriends'
import { useDirectConversations } from '~/composables/community/useDirectConversations'
import { useDmGroups } from '~/composables/community/useDmGroups'
import { useCommunityNotifications } from '~/composables/community/useCommunityNotifications'
import { useMarketplaceAssets } from '~/composables/marketplace/useMarketplaceAssets'
import { useAssetInstall } from '~/composables/marketplace/useAssetInstall'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'
import { usePhones } from '~/composables/phones/usePhones'
import { usePhoneAccess } from '~/composables/phones/usePhoneAccess'

export function createAppComposables(ownerScope: EffectScope | undefined) {
  const auth = useAuth()
  let accountEpoch = 0
  const trackAccount = () => watch(auth.userId, () => { accountEpoch++ }, { flush: 'sync' })
  // Lazy construction may run from an event handler. Attach the observer to
  // the composable owner's scope so its lifetime still follows that owner.
  if (ownerScope?.active) ownerScope.run(trackAccount)
  else trackAccount()
  return {
    deepLinks: useDeepLinks(),
    auth,
    accountEpoch: () => accountEpoch,
    collabScreens: useCollabScreens(),
    panelExpand: usePanelExpand(),
    kwami: useKwamiPanel(),
    copilotPanel: useCopilotPanel(),
    account: useAccount(),
    community: useCommunity(),
    marketplacePanel: useMarketplacePanel(),
    connectionsPanel: useConnectionsPanel(),
    notificationsPopup: useNotificationsPopup(),
    messagesPopup: useMessagesPopup(),
    notices: useNoticeHistory(),
    header: useHeaderChrome(),
    rail: useWorkspaceRail(),
    toolbar: useToolbar(),
    dock: useDockVisibility(),
    appearance: useAppearance(),
    uiZoom: useUiZoom(),
    copilotPrefs: useCopilotPrefs(),
    library: useWidgetLibrary(),
    screenClose: useScreenClose(),
    focus: useWidgetFocus(),
    view: useWidgetView(),
    editorTab: useWidgetEditorTab(),
    rerender: useWidgetRerender(),
    capture: useWidgetCapture(),
    layer: useCanvasBoxLayer(),
    customPanels:useCustomPanels(),
    panelBehavior:usePanelBehavior(),
    recycle: useRecycleBin(),
    orderConfirm: useOrderConfirm(),
    friends: useCommunityFriends(),
    conversations: useDirectConversations(),
    dmGroups: useDmGroups(),
    notifications: useCommunityNotifications(),
    marketplaceAssets: useMarketplaceAssets(),
    assetInstall: useAssetInstall(),
    webAccess: useWebEmbedAccess(),
    phones: usePhones(),
    phoneAccess: usePhoneAccess(),
    imageUpload: useDashboardImageUpload()
  }
}

export type AppComposables = ReturnType<typeof createAppComposables>

export interface AppDepsContext {
  nuxtApp: ReturnType<typeof useNuxtApp>
  dashboards: ReturnType<typeof useDashboards>
  /** The composables, created once inside the Nuxt context. */
  c: () => AppComposables
  /** Run a composable factory (one that creates per-call state) in the Nuxt context. */
  inCtx: <T>(fn: () => T) => T
  t: (key: string, args?: Record<string, unknown>) => string
  findScreen: (screenId: string) => { ws: Workspace, d: Dashboard } | null
  findWidget: (widgetId: string) => { ws: Workspace, d: Dashboard, title: string, locked: boolean, hidden: boolean } | null
  /** Most dashboard ops act on the ACTIVE workspace's screens; bring the right one up. */
  activateWorkspaceOf: (screenId: string) => Dashboard
  tree: () => AppTree
  snapshot: () => AppStateSnapshot
  showWidget: (hit: ScreenHit & { widget: AppTreeWidget }) => Promise<void>
  /** The overlay a box is in right now (its own, published by useCanvasBox). */
  overlayOf: (widgetId: string) => 'maximized' | 'fullscreen' | null
  surfaceKey: (s: AppSurface) => Exclude<AppSurface, 'kwami'>
  /** Throws once the request is aborted or the signed-in account changed. */
  assertCurrent: () => void
  /** The conversation this build serves ('' outside one). */
  conversationKey: string
  opts: { signal?: AbortSignal, conversationId?: string }
}
