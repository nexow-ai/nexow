// Product tips shown as periodic toasts. Titles/descriptions live in i18n
// (`tips.items.<id>.title` / `.description`); icons + categories stay here so
// the catalog remains a single source of tip identity.

export type TipCategory =
  | 'canvas'
  | 'widgets'
  | 'panels'
  | 'chrome'
  | 'screens'
  | 'library'
  | 'marketplace'
  | 'community'
  | 'copilot'
  | 'connectors'
  | 'themes'
  | 'shortcuts'
  | 'privacy'
  | 'settings'
  | 'developer'
  | 'fun'

export interface TipDef {
  id: string
  icon: string
  category: TipCategory
}

export const TIP_CATALOG: readonly TipDef[] = [
  { id: 'rightClick', icon: 'i-lucide-mouse-pointer-click', category: 'chrome' },
  { id: 'shortcuts', icon: 'i-lucide-keyboard', category: 'shortcuts' },
  { id: 'groupWidgets', icon: 'i-lucide-group', category: 'widgets' },
  { id: 'linkWidgets', icon: 'i-lucide-link', category: 'widgets' },
  { id: 'lockDashboard', icon: 'i-lucide-lock', category: 'canvas' },
  { id: 'undoRedo', icon: 'i-lucide-undo-2', category: 'canvas' },
  { id: 'library', icon: 'i-lucide-library', category: 'library' },
  { id: 'marketplace', icon: 'i-lucide-store', category: 'marketplace' },
  { id: 'copilot', icon: 'i-lucide-sparkles', category: 'copilot' },
  { id: 'connectors', icon: 'i-lucide-unplug', category: 'connectors' },
  { id: 'themes', icon: 'i-lucide-palette', category: 'themes' },
  { id: 'autohide', icon: 'i-lucide-panel-top', category: 'chrome' },
  { id: 'fullscreen', icon: 'i-lucide-maximize', category: 'chrome' },
  { id: 'panelButtons', icon: 'i-lucide-layout-panel-left', category: 'panels' },
  { id: 'screenshot', icon: 'i-lucide-camera', category: 'chrome' },
  { id: 'screenRecording', icon: 'i-lucide-circle-dot', category: 'chrome' },
  { id: 'community', icon: 'i-lucide-users', category: 'community' },
  { id: 'multiSelect', icon: 'i-lucide-square-mouse-pointer', category: 'widgets' },
  { id: 'saveScreen', icon: 'i-lucide-save', category: 'library' },
  { id: 'joinWidgets', icon: 'i-lucide-columns-3', category: 'widgets' },
  { id: 'mosaicTabs', icon: 'i-lucide-layout-grid', category: 'canvas' },
  { id: 'autoLayoutPresets', icon: 'i-lucide-layout-dashboard', category: 'canvas' },
  { id: 'hideWidgetOnCanvas', icon: 'i-lucide-eye-off', category: 'widgets' },
  { id: 'locateWidget', icon: 'i-lucide-crosshair', category: 'widgets' },
  { id: 'lockSingleWidget', icon: 'i-lucide-lock-keyhole', category: 'widgets' },
  { id: 'hideWidgetHeader', icon: 'i-lucide-panel-top-dashed', category: 'widgets' },
  { id: 'canvasPanScroll', icon: 'i-lucide-unfold-horizontal', category: 'canvas' },
  { id: 'resizeNeighbors', icon: 'i-lucide-move-horizontal', category: 'canvas' },
  { id: 'widgetContentZoom', icon: 'i-lucide-zoom-in', category: 'widgets' },
  { id: 'dropImagesOnCanvas', icon: 'i-lucide-image-plus', category: 'canvas' },
  { id: 'saveWorkspace', icon: 'i-lucide-briefcase', category: 'library' },
  { id: 'archiveGroupOnClose', icon: 'i-lucide-archive', category: 'widgets' },
  { id: 'pauseWidgetLinks', icon: 'i-lucide-unlink', category: 'widgets' },
  { id: 'resumeDraft', icon: 'i-lucide-message-square-reply', category: 'copilot' },
  { id: 'jumpToScreenNumber', icon: 'i-lucide-hash', category: 'screens' },
  { id: 'screenTabMenu', icon: 'i-lucide-folder-cog', category: 'screens' },
  { id: 'panelOverlayMode', icon: 'i-lucide-layers', category: 'panels' },
  { id: 'moveToolbarEdge', icon: 'i-lucide-grip-vertical', category: 'chrome' },
  { id: 'dockCustomize', icon: 'i-lucide-dock', category: 'chrome' },
  { id: 'sendWidgetToCopilot', icon: 'i-lucide-send', category: 'copilot' },
  { id: 'privacyMode', icon: 'i-lucide-shield', category: 'privacy' },
  { id: 'backupRestore', icon: 'i-lucide-hard-drive-download', category: 'settings' },
  { id: 'libraryBulkSelect', icon: 'i-lucide-list-checks', category: 'library' },
  { id: 'reuseMatchingWidgets', icon: 'i-lucide-copy-plus', category: 'library' },
  { id: 'editWidgetCode', icon: 'i-lucide-message-square', category: 'widgets' },
  { id: 'widgetLogsTab', icon: 'i-lucide-scroll-text', category: 'widgets' },
  { id: 'publishSavedLayout', icon: 'i-lucide-upload', category: 'marketplace' },
  { id: 'panelRightClickInfo', icon: 'i-lucide-info', category: 'panels' },
  { id: 'panelButtonLabels', icon: 'i-lucide-text', category: 'panels' },
  { id: 'copilotQuickToggles', icon: 'i-lucide-sliders-horizontal', category: 'copilot' },
  { id: 'installApp', icon: 'i-lucide-monitor-down', category: 'settings' },
  { id: 'screenshotCropPublish', icon: 'i-lucide-crop', category: 'community' },
  { id: 'manualCloudSync', icon: 'i-lucide-cloud-cog', category: 'settings' },
  { id: 'ungroupWidgets', icon: 'i-lucide-ungroup', category: 'widgets' },
  { id: 'rightClickMaximize', icon: 'i-lucide-maximize-2', category: 'widgets' },
  { id: 'rightClickDownloadImage', icon: 'i-lucide-image-down', category: 'widgets' },
  { id: 'rightClickShareToPost', icon: 'i-lucide-share', category: 'community' },
  { id: 'rightClickReportBug', icon: 'i-lucide-bug', category: 'settings' },
  { id: 'rightClickToolbarActions', icon: 'i-lucide-sliders-horizontal', category: 'chrome' },
  { id: 'ctxMenuHeaderShowDock', icon: 'i-lucide-dock', category: 'chrome' },
  { id: 'ctxMenuHeaderShowToolbar', icon: 'i-lucide-panel-bottom', category: 'chrome' },
  { id: 'ctxMenuWorkspaceIcon', icon: 'i-lucide-folder-pen', category: 'chrome' },
  { id: 'ctxMenuWorkspaceRail', icon: 'i-lucide-panel-left', category: 'chrome' },
  { id: 'ctxMenuPanelHideFromBar', icon: 'i-lucide-eye-off', category: 'panels' },
  { id: 'ctxMenuPanelOneAtATime', icon: 'i-lucide-square-stack', category: 'panels' },
  { id: 'ctxMenuPanelResizable', icon: 'i-lucide-move-horizontal', category: 'panels' },
  { id: 'ctxMenuPanelSettingsJump', icon: 'i-lucide-settings-2', category: 'panels' },
  { id: 'ctxMenuDockMinimizeReset', icon: 'i-lucide-minimize-2', category: 'chrome' },
  { id: 'ctxMenuEmptyChrome', icon: 'i-lucide-mouse-pointer-2', category: 'chrome' },
  { id: 'rightClickAgain', icon: 'i-lucide-laugh', category: 'fun' },
  { id: 'coffeeBeforeCharts', icon: 'i-lucide-coffee', category: 'fun' },
  { id: 'ghostWidgets', icon: 'i-lucide-ghost', category: 'fun' },
  { id: 'catOnKeyboard', icon: 'i-lucide-cat', category: 'fun' },
  { id: 'toTheMoonLayout', icon: 'i-lucide-moon-star', category: 'fun' },
  { id: 'bananaPeelUndo', icon: 'i-lucide-banana', category: 'fun' },
  { id: 'rocketBeforeReady', icon: 'i-lucide-rocket', category: 'fun' },
  { id: 'dramaFreePanels', icon: 'i-lucide-drama', category: 'fun' },
  { id: 'wifiBlamesNobody', icon: 'i-lucide-wifi-off', category: 'fun' },
  { id: 'partyWhenItWorks', icon: 'i-lucide-party-popper', category: 'fun' },
  { id: 'sandboxNoNetwork', icon: 'i-lucide-shield-off', category: 'developer' },
  { id: 'ctxDataHttp', icon: 'i-lucide-globe', category: 'developer' },
  { id: 'directFetchBlocked', icon: 'i-lucide-circle-x', category: 'developer' },
  { id: 'cloudConnectionTier2', icon: 'i-lucide-server', category: 'connectors' },
  { id: 'linkTopicVocabulary', icon: 'i-lucide-tags', category: 'widgets' },
  { id: 'linkJsonSafe', icon: 'i-lucide-brackets', category: 'widgets' },
  { id: 'widgetStatePersist', icon: 'i-lucide-bookmark', category: 'widgets' },
  { id: 'widgetOnResume', icon: 'i-lucide-play-circle', category: 'widgets' },
  { id: 'orderConfirmGate', icon: 'i-lucide-shield-check', category: 'privacy' },
  { id: 'databaseUseQuery', icon: 'i-lucide-table-2', category: 'connectors' },
  { id: 'getVenueDocTool', icon: 'i-lucide-book-open', category: 'connectors' },
  { id: 'codegenPrivateKey', icon: 'i-lucide-key-round', category: 'copilot' },
  { id: 'backgroundWidgetBuild', icon: 'i-lucide-cloud-upload', category: 'widgets' },
  { id: 'widgetVersionHistory', icon: 'i-lucide-git-branch', category: 'widgets' },
  { id: 'turboBuilds', icon: 'i-lucide-zap', category: 'widgets' },
  { id: 'widgetAppTabs', icon: 'i-lucide-app-window', category: 'widgets' },
  { id: 'insertWeb', icon: 'i-lucide-globe', category: 'widgets' },
  { id: 'screensLivePictures', icon: 'i-lucide-gallery-thumbnails', category: 'screens' },
  { id: 'roomsLive', icon: 'i-lucide-radio', category: 'community' },
  { id: 'kwamiVoice', icon: 'i-lucide-mic', category: 'copilot' },
  { id: 'daoVote', icon: 'i-lucide-landmark', category: 'community' },
  { id: 'phonesAndPcs', icon: 'i-lucide-smartphone', category: 'widgets' },
  { id: 'appLock', icon: 'i-lucide-lock-keyhole', category: 'privacy' }
] as const

/** One minute in ms — the unit of the escalating tip schedule. */
export const TIP_MINUTE_MS = 60 * 1000

/**
 * Delay before tip `n` (1-based): n minutes.
 * First tip after 1 min, second after 2 more, third after 3 more, …
 */
export function tipIntervalMs(n: number): number {
  return Math.max(1, Math.floor(n)) * TIP_MINUTE_MS
}

export const TIP_TOAST_DURATION_MS = 10_000

/** The conditions the tips plugin checks before surfacing a tip. */
export interface TipGateInput {
  /** The user's tips preference. */
  tipsEnabled: boolean
  /** Workspace mounted — tips must never fire on the splash or the auth wall. */
  bootReady: boolean
  /** Tab is on screen; a tip nobody sees is a tip wasted. */
  visible: boolean
  /** The onboarding robot is mid-interview or mid-tour and owns the screen. */
  onboardingActive: boolean
  /** A tip's Try walk-through is playing — the next tip must not land on it. */
  demoActive: boolean
}

/**
 * Whether a tip may be shown right now. Pure so the rules are testable without
 * driving the plugin's timer loop.
 *
 * The onboarding clause is the subtle one: the first tip is armed 1 minute after
 * boot, but a new account's interview plus tour is ~50s of TYPING before any human
 * reading or clicking — so without it, virtually every new user gets tips landing
 * on top of the robot mid-sentence, and another every 1–5 minutes after that.
 * A blocked tip is re-armed by the caller, so this defers rather than discards.
 */
export function canShowTip(s: TipGateInput): boolean {
  return s.tipsEnabled && s.bootReady && s.visible && !s.onboardingActive && !s.demoActive
}
