// The tip toast's "Try": a short walk-through of one tip, told by the onboarding
// robot over the real chrome (TipDemo.vue reuses the tour's spotlight and stage).
//
// Each demo is one to three steps. A step names the element to spotlight, and
// optionally a panel to open (and which tab of it) while the robot explains.
// Copy lives in i18n under `tips.demos.<tip>.<step>`; the bubble's title is the
// tip's own title. Tips with nothing on screen to point at (the developer notes)
// have no demo, so their toast simply doesn't offer Try.

import { panelAnchor, type PanelKey, type TourStop } from '~/onboarding/script'
import type { LibraryPanelTab } from '~/composables/library/useWidgetLibrary'
import type { SettingsTab } from '~/composables/settings/useSettings'
import type { ConnectionsTab } from '~/connections/connectionCatalog'

export interface TipDemoStep {
  /** Copy key: `tips.demos.<tip>.<id>`. */
  id: string
  /** What to spotlight — see TourStop.anchor (fallbacks in order). */
  anchor: TourStop['anchor']
  /** Panel to open while this step is up; the demo puts the chrome back after. */
  panel?: PanelKey
  /** Tab to show inside `panel` (library, settings and connectors only), restored after. */
  tab?: LibraryPanelTab | SettingsTab | ConnectionsTab
  side: TourStop['side']
}

// ---- anchors ----------------------------------------------------------------
// Most are the chrome's own classes; the rest are `data-tour` stamps added for
// the tour and these demos. A missing anchor degrades to a centred bubble, so
// every chain ends on something that's always there where it can. The toolbar
// and the dock dock to any edge the user likes, so their steps use side 'auto'.

const CANVAS = '[data-tour="canvas"]'
const RAIL = '[data-tour="rail"]'
const HEADER = '[data-tour="header"]'
const PANEL_STRIP = '[data-tour="panel-strip"]'
const TOOLBAR = '[data-tour="toolbar"]'
const DOCK = '[data-tour="dock"]'
/** The open side panels — the surface the panel menus live on. */
const PANELS = ['.chrome-panel-stack', panelAnchor('library')]
const WORKSPACE = ['.chrome-tab-rail--active', RAIL]
const SCREEN_TAB = ['.chrome-tab-screen--active', '[data-tour="screen-tabs"]']
/** A widget's header (its title bubbles to the widget menu), else the box itself. */
const WIDGET = ['[data-widget-id] .widget-hdr', '[data-widget-id]', CANVAS]
const GROUP = ['[data-group-id] .widget-hdr', '[data-group-id]', CANVAS]

/** One toolbar action, falling back to the tray when the user hid that action. */
function toolbarAction(id: string): readonly string[] {
  return [`[data-tour="toolbar-${id}"]`, TOOLBAR]
}

function panelStep(
  id: string,
  panel: PanelKey,
  tab?: TipDemoStep['tab']
): TipDemoStep {
  return { id, anchor: [panelAnchor(panel), '.chrome-panel-stack'], panel, tab, side: 'left' }
}

/** Steps about a panel's own surface: open one so there is a surface to point at. */
function panelSurfaceStep(id: string): TipDemoStep {
  return { id, anchor: PANELS, panel: 'library', side: 'left' }
}

const widgetStep = (id: string): TipDemoStep => ({ id, anchor: WIDGET, side: 'bottom' })
const headerStep = (id: string): TipDemoStep => ({ id, anchor: HEADER, side: 'bottom' })

export const TIP_DEMOS: Readonly<Record<string, readonly TipDemoStep[]>> = {
  rightClick: [
    widgetStep('widget'),
    headerStep('header'),
    { id: 'dock', anchor: DOCK, side: 'auto' }
  ],
  shortcuts: [panelStep('list', 'settings', 'shortcuts')],
  groupWidgets: [widgetStep('select'), widgetStep('group')],
  linkWidgets: [
    { id: 'port', anchor: ['[data-widget-id]', CANVAS], side: 'bottom' },
    widgetStep('menu')
  ],
  lockDashboard: [{ id: 'lock', anchor: toolbarAction('toggle-lock'), side: 'auto' }],
  undoRedo: [
    { id: 'undo', anchor: toolbarAction('undo'), side: 'auto' },
    { id: 'redo', anchor: toolbarAction('redo'), side: 'auto' }
  ],
  library: [panelStep('library', 'library', 'library')],
  marketplace: [panelStep('browse', 'library', 'marketplace')],
  copilot: [panelStep('ask', 'copilot')],
  connectors: [panelStep('connect', 'connectors')],
  themes: [panelStep('pick', 'settings', 'themes')],
  autohide: [headerStep('header'), { id: 'rail', anchor: RAIL, side: 'right' }],
  fullscreen: [headerStep('header')],
  panelButtons: [{ id: 'strip', anchor: PANEL_STRIP, side: 'bottom' }],
  screenshot: [{ id: 'camera', anchor: toolbarAction('screenshot'), side: 'auto' }],
  screenRecording: [{ id: 'camera', anchor: toolbarAction('screenshot'), side: 'auto' }],
  community: [panelStep('browse', 'community')],
  multiSelect: [widgetStep('select')],
  saveScreen: [panelStep('save', 'library', 'screens')],
  joinWidgets: [widgetStep('join')],
  mosaicTabs: [{ id: 'toggle', anchor: GROUP, side: 'bottom' }],
  autoLayoutPresets: [{ id: 'arrange', anchor: toolbarAction('auto-layout'), side: 'auto' }],
  hideWidgetOnCanvas: [widgetStep('hide'), panelStep('find', 'library', 'on-canvas')],
  locateWidget: [panelStep('locate', 'library', 'on-canvas')],
  lockSingleWidget: [widgetStep('lock')],
  hideWidgetHeader: [widgetStep('hide')],
  canvasPanScroll: [{ id: 'canvas', anchor: CANVAS, side: 'bottom' }],
  resizeNeighbors: [panelStep('setting', 'settings', 'general')],
  widgetContentZoom: [widgetStep('zoom')],
  dropImagesOnCanvas: [{ id: 'drop', anchor: CANVAS, side: 'bottom' }],
  saveWorkspace: [panelStep('save', 'library', 'workspaces')],
  archiveGroupOnClose: [panelStep('groups', 'library', 'groups')],
  pauseWidgetLinks: [widgetStep('wires')],
  resumeDraft: [panelStep('drafts', 'library', 'library')],
  jumpToScreenNumber: [{ id: 'tabs', anchor: SCREEN_TAB, side: 'bottom' }],
  screenTabMenu: [{ id: 'tab', anchor: SCREEN_TAB, side: 'bottom' }],
  panelOverlayMode: [panelSurfaceStep('panel')],
  moveToolbarEdge: [{ id: 'grips', anchor: TOOLBAR, side: 'auto' }],
  dockCustomize: [{ id: 'dock', anchor: DOCK, side: 'auto' }],
  sendWidgetToCopilot: [widgetStep('send')],
  privacyMode: [panelStep('privacy', 'settings', 'security')],
  backupRestore: [panelStep('backup', 'settings', 'general')],
  libraryBulkSelect: [panelStep('select', 'library', 'library')],
  reuseMatchingWidgets: [{ id: 'add', anchor: toolbarAction('add-widget'), side: 'auto' }],
  editWidgetCode: [widgetStep('code')],
  widgetLogsTab: [widgetStep('logs')],
  publishSavedLayout: [panelStep('publish', 'library', 'library')],
  panelRightClickInfo: [panelSurfaceStep('panel')],
  panelButtonLabels: [headerStep('header')],
  copilotQuickToggles: [panelStep('shortcuts', 'settings', 'shortcuts')],
  installApp: [panelStep('install', 'settings', 'device')],
  screenshotCropPublish: [{ id: 'camera', anchor: toolbarAction('screenshot'), side: 'auto' }],
  manualCloudSync: [{ id: 'sync', anchor: TOOLBAR, side: 'auto' }],
  ungroupWidgets: [{ id: 'ungroup', anchor: GROUP, side: 'bottom' }],
  rightClickMaximize: [widgetStep('maximize')],
  rightClickDownloadImage: [widgetStep('download')],
  rightClickShareToPost: [widgetStep('share')],
  rightClickReportBug: [widgetStep('widget')],
  rightClickToolbarActions: [{ id: 'toolbar', anchor: TOOLBAR, side: 'auto' }],
  ctxMenuHeaderShowDock: [headerStep('header')],
  ctxMenuHeaderShowToolbar: [headerStep('header')],
  ctxMenuWorkspaceIcon: [{ id: 'square', anchor: WORKSPACE, side: 'right' }],
  ctxMenuWorkspaceRail: [{ id: 'rail', anchor: RAIL, side: 'right' }],
  ctxMenuPanelHideFromBar: [panelSurfaceStep('panel')],
  ctxMenuPanelOneAtATime: [{ id: 'strip', anchor: PANEL_STRIP, side: 'bottom' }],
  ctxMenuPanelResizable: [panelSurfaceStep('panel')],
  ctxMenuPanelSettingsJump: [panelSurfaceStep('panel')],
  ctxMenuDockMinimizeReset: [{ id: 'dock', anchor: DOCK, side: 'auto' }],
  ctxMenuEmptyChrome: [
    { id: 'strip', anchor: PANEL_STRIP, side: 'bottom' },
    { id: 'toolbar', anchor: TOOLBAR, side: 'auto' }
  ],
  codegenPrivateKey: [panelStep('setting', 'connectors', 'ai')],
  widgetAppTabs: [widgetStep('tabs')],
  insertWeb: [{ id: 'add', anchor: toolbarAction('add-widget'), side: 'auto' }],
  screensLivePictures: [panelStep('screens', 'library', 'screens')],
  roomsLive: [panelStep('rooms', 'community')],
  kwamiVoice: [panelStep('talk', 'copilot')],
  daoVote: [panelStep('dao', 'community')],
  phonesAndPcs: [widgetStep('box')],
  appLock: [panelStep('lock', 'settings', 'security')]
}

/** The joke tips are about a real feature — Try shows that feature's demo. */
export const TIP_DEMO_ALIASES: Readonly<Record<string, string>> = {
  rightClickAgain: 'rightClick',
  coffeeBeforeCharts: 'lockDashboard',
  ghostWidgets: 'hideWidgetOnCanvas',
  catOnKeyboard: 'jumpToScreenNumber',
  toTheMoonLayout: 'autoLayoutPresets',
  bananaPeelUndo: 'undoRedo',
  dramaFreePanels: 'ctxMenuPanelOneAtATime',
  wifiBlamesNobody: 'manualCloudSync',
  partyWhenItWorks: 'screenshot'
}

/** The tip whose demo `tipId`'s Try button plays, or null when it has none. */
export function tipDemoId(tipId: string): string | null {
  const id = TIP_DEMO_ALIASES[tipId] ?? tipId
  return TIP_DEMOS[id]?.length ? id : null
}
