// Product tips shown as periodic toasts. Titles/descriptions live in i18n
// (`tips.items.<id>.title` / `.description`); icons stay here so the catalog
// remains a single source of tip identity.

export interface TipDef {
  id: string
  icon: string
}

export const TIP_CATALOG: readonly TipDef[] = [
  { id: 'rightClick', icon: 'i-lucide-mouse-pointer-click' },
  { id: 'shortcuts', icon: 'i-lucide-keyboard' },
  { id: 'groupWidgets', icon: 'i-lucide-group' },
  { id: 'linkWidgets', icon: 'i-lucide-link' },
  { id: 'lockDashboard', icon: 'i-lucide-lock' },
  { id: 'undoRedo', icon: 'i-lucide-undo-2' },
  { id: 'library', icon: 'i-lucide-library' },
  { id: 'marketplace', icon: 'i-lucide-store' },
  { id: 'copilot', icon: 'i-lucide-sparkles' },
  { id: 'bots', icon: 'i-lucide-bot' },
  { id: 'connectors', icon: 'i-lucide-unplug' },
  { id: 'themes', icon: 'i-lucide-palette' },
  { id: 'autohide', icon: 'i-lucide-panel-top' },
  { id: 'fullscreen', icon: 'i-lucide-maximize' },
  { id: 'panelButtons', icon: 'i-lucide-layout-panel-left' },
  { id: 'screenshot', icon: 'i-lucide-camera' },
  { id: 'community', icon: 'i-lucide-share-2' },
  { id: 'agents', icon: 'i-lucide-brain' },
  { id: 'multiSelect', icon: 'i-lucide-square-mouse-pointer' },
  { id: 'saveScreen', icon: 'i-lucide-save' },
  { id: 'joinWidgets', icon: 'i-lucide-columns-3' },
  { id: 'mosaicTabs', icon: 'i-lucide-layout-grid' },
  { id: 'autoLayoutPresets', icon: 'i-lucide-layout-dashboard' },
  { id: 'hideWidgetOnCanvas', icon: 'i-lucide-eye-off' },
  { id: 'locateWidget', icon: 'i-lucide-crosshair' },
  { id: 'lockSingleWidget', icon: 'i-lucide-lock-keyhole' },
  { id: 'hideWidgetHeader', icon: 'i-lucide-panel-top-dashed' },
  { id: 'canvasPanScroll', icon: 'i-lucide-unfold-horizontal' },
  { id: 'resizeNeighbors', icon: 'i-lucide-move-horizontal' },
  { id: 'widgetContentZoom', icon: 'i-lucide-zoom-in' },
  { id: 'dropImagesOnCanvas', icon: 'i-lucide-image-plus' },
  { id: 'saveWorkspace', icon: 'i-lucide-briefcase' },
  { id: 'archiveGroupOnClose', icon: 'i-lucide-archive' },
  { id: 'pauseWidgetLinks', icon: 'i-lucide-unlink' },
  { id: 'resumeDraft', icon: 'i-lucide-message-square-reply' },
  { id: 'jumpToScreenNumber', icon: 'i-lucide-hash' },
  { id: 'screenTabMenu', icon: 'i-lucide-folder-cog' },
  { id: 'panelOverlayMode', icon: 'i-lucide-layers' },
  { id: 'moveToolbarEdge', icon: 'i-lucide-grip-vertical' },
  { id: 'dockCustomize', icon: 'i-lucide-dock' },
  { id: 'sendWidgetToCopilot', icon: 'i-lucide-send' },
  { id: 'missionControl', icon: 'i-lucide-radar' },
  { id: 'privacyMode', icon: 'i-lucide-shield' },
  { id: 'backupRestore', icon: 'i-lucide-hard-drive-download' },
  { id: 'libraryBulkSelect', icon: 'i-lucide-list-checks' },
  { id: 'reuseMatchingWidgets', icon: 'i-lucide-copy-plus' },
  { id: 'editWidgetCode', icon: 'i-lucide-code' },
  { id: 'widgetLogsTab', icon: 'i-lucide-scroll-text' },
  { id: 'publishSavedLayout', icon: 'i-lucide-upload' },
  { id: 'panelRightClickInfo', icon: 'i-lucide-info' },
  { id: 'panelButtonLabels', icon: 'i-lucide-text' },
  { id: 'copilotQuickToggles', icon: 'i-lucide-sliders-horizontal' },
  { id: 'installApp', icon: 'i-lucide-monitor-down' },
  { id: 'screenshotCropPublish', icon: 'i-lucide-crop' },
  { id: 'manualCloudSync', icon: 'i-lucide-cloud-cog' },
  { id: 'ungroupWidgets', icon: 'i-lucide-ungroup' },
  { id: 'rightClickMaximize', icon: 'i-lucide-maximize-2' },
  { id: 'rightClickDownloadImage', icon: 'i-lucide-image-down' },
  { id: 'rightClickShareToPost', icon: 'i-lucide-share' },
  { id: 'rightClickReportBug', icon: 'i-lucide-bug' },
  { id: 'rightClickToolbarActions', icon: 'i-lucide-sliders-horizontal' },
  { id: 'ctxMenuHeaderShowDock', icon: 'i-lucide-dock' },
  { id: 'ctxMenuHeaderShowToolbar', icon: 'i-lucide-panel-bottom' },
  { id: 'ctxMenuWorkspaceIcon', icon: 'i-lucide-folder-pen' },
  { id: 'ctxMenuWorkspaceRail', icon: 'i-lucide-panel-left' },
  { id: 'ctxMenuPanelHideFromBar', icon: 'i-lucide-eye-off' },
  { id: 'ctxMenuPanelOneAtATime', icon: 'i-lucide-square-stack' },
  { id: 'ctxMenuPanelResizable', icon: 'i-lucide-move-horizontal' },
  { id: 'ctxMenuPanelSettingsJump', icon: 'i-lucide-settings-2' },
  { id: 'ctxMenuDockMinimizeReset', icon: 'i-lucide-minimize-2' },
  { id: 'ctxMenuEmptyChrome', icon: 'i-lucide-mouse-pointer-2' },
  { id: 'rightClickAgain', icon: 'i-lucide-laugh' },
  { id: 'coffeeBeforeCharts', icon: 'i-lucide-coffee' },
  { id: 'ghostWidgets', icon: 'i-lucide-ghost' },
  { id: 'catOnKeyboard', icon: 'i-lucide-cat' },
  { id: 'toTheMoonLayout', icon: 'i-lucide-moon-star' },
  { id: 'bananaPeelUndo', icon: 'i-lucide-banana' },
  { id: 'rocketBeforeReady', icon: 'i-lucide-rocket' },
  { id: 'dramaFreePanels', icon: 'i-lucide-drama' },
  { id: 'wifiBlamesNobody', icon: 'i-lucide-wifi-off' },
  { id: 'partyWhenItWorks', icon: 'i-lucide-party-popper' },
  { id: 'sandboxNoNetwork', icon: 'i-lucide-shield-off' },
  { id: 'ctxDataHttp', icon: 'i-lucide-globe' },
  { id: 'directFetchBlocked', icon: 'i-lucide-circle-x' },
  { id: 'botWidgetBus', icon: 'i-lucide-radio-tower' },
  { id: 'agentSignalBus', icon: 'i-lucide-megaphone' },
  { id: 'botWebhookJson', icon: 'i-lucide-webhook' },
  { id: 'botDatabaseSink', icon: 'i-lucide-database-zap' },
  { id: 'botDryRunPreview', icon: 'i-lucide-flask-conical' },
  { id: 'cloudConnectionTier2', icon: 'i-lucide-server' },
  { id: 'linkTopicVocabulary', icon: 'i-lucide-tags' },
  { id: 'linkJsonSafe', icon: 'i-lucide-brackets' },
  { id: 'widgetStatePersist', icon: 'i-lucide-bookmark' },
  { id: 'widgetOnResume', icon: 'i-lucide-play-circle' },
  { id: 'orderConfirmGate', icon: 'i-lucide-shield-check' },
  { id: 'databaseUseQuery', icon: 'i-lucide-table-2' },
  { id: 'getVenueDocTool', icon: 'i-lucide-book-open' },
  { id: 'codegenPrivateKey', icon: 'i-lucide-key-round' },
  { id: 'backgroundWidgetBuild', icon: 'i-lucide-cloud-upload' },
  { id: 'widgetVersionHistory', icon: 'i-lucide-git-branch' },
  { id: 'agentDeploySnapshot', icon: 'i-lucide-package-check' }
] as const

/** Delay before the first tip after the workspace becomes ready. */
export const TIP_FIRST_INTERVAL_MS = 1 * 60 * 1000
/** Inclusive lower bound for the random gap between subsequent tips. */
export const TIP_INTERVAL_MIN_MS = 1 * 60 * 1000
/** Inclusive upper bound for the random gap between subsequent tips. */
export const TIP_INTERVAL_MAX_MS = 5 * 60 * 1000

/** Random delay in [TIP_INTERVAL_MIN_MS, TIP_INTERVAL_MAX_MS]. */
export function nextTipIntervalMs(): number {
  const span = TIP_INTERVAL_MAX_MS - TIP_INTERVAL_MIN_MS
  return TIP_INTERVAL_MIN_MS + Math.random() * span
}

export const TIP_TOAST_DURATION_MS = 10_000
