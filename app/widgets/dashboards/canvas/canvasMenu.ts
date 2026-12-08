// DashboardCanvas: the items of the canvas's right-click (and long-press) menu.
import { computed, type Ref } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard, useDashboards } from '~/composables/widgets/useDashboards'
import { CANVAS_ZOOM_DEFAULT, CANVAS_ZOOM_MAX, CANVAS_ZOOM_MIN } from '~/utils/dashboard/zoom'
import { BOARD_INSERT_MENU, type BoardElement, type BoardElementKind } from '~/utils/dashboard/boardElement'
import { FULLSCREEN_KBDS, type useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import type { useScreenCollab } from '~/composables/collab/useScreenCollab'
import type { useShareHost } from '~/composables/marketplace/useShareHost'
import type { useScreenBundle } from '~/composables/widgets/useScreenBundle'
import type { BoardTools } from '~/widgets/dashboards/canvas/useBoardTools'

type Dashboards = ReturnType<typeof useDashboards>
type ScreenBundle = ReturnType<typeof useScreenBundle>

export interface CanvasMenuDeps {
  dashboard: () => Dashboard
  t: (key: string, params?: Record<string, unknown>) => string
  kbdsFor: ReturnType<typeof useShortcutConfig>['kbdsFor']
  // canvas state
  locked: Ref<boolean>
  reflow: Ref<boolean>
  zoom: Ref<number>
  allowXScroll: Ref<boolean>
  allowYScroll: Ref<boolean>
  boardElements: Ref<BoardElement[]>
  // app chrome toggles
  fullscreen: Ref<boolean>
  toggleFullscreen: () => unknown
  autoHide: Ref<boolean>
  toggleAutoHide: () => unknown
  railAutoHide: Ref<boolean>
  toggleRailAutoHide: () => unknown
  trayVisible: Ref<boolean>
  toggleTray: () => unknown
  showReportBugModal: () => unknown
  // screen bundle + sharing
  exportingScreen: Ref<boolean>
  importingScreen: Ref<boolean>
  exportScreen: ScreenBundle['exportScreen']
  importScreen: ScreenBundle['importScreen']
  isCollabGuest: Ref<boolean>
  collabSession: Ref<ReturnType<ReturnType<typeof useScreenCollab>['sessionForScreen']>>
  collabInviteOpen: Ref<boolean>
  shareHost: ReturnType<typeof useShareHost>
  // dialogs the menu opens
  confirmClearOpen: Ref<boolean>
  confirmRemoveOpen: Ref<boolean>
  // actions
  dashboards: Dashboards['dashboards']
  activeWorkspace: Dashboards['activeWorkspace']
  addWidget: Dashboards['addWidget']
  showHiddenWidgets: Dashboards['showHiddenWidgets']
  focusWidget: Dashboards['focusWidget']
  setGroupActiveTab: Dashboards['setGroupActiveTab']
  toggleLock: Dashboards['toggleLock']
  zoomCanvas: Dashboards['zoomCanvas']
  resetCanvasZoom: Dashboards['resetCanvasZoom']
  zoomToFit: () => boolean
  toggleAllowXScroll: Dashboards['toggleAllowXScroll']
  toggleAllowYScroll: Dashboards['toggleAllowYScroll']
  onInsertBoardKind: (kind: BoardElementKind) => void
  /** PDF / Audio: pick a file and drop it in a File widget (see canvasBoardInsert). */
  startFromPalette: (kind: 'pdf' | 'audio') => void
  openHiggsfield: () => void
  boardTools: BoardTools
}

// Right-click context menu for the canvas.
export function createCanvasMenuItems({
  dashboard,
  t,
  kbdsFor,
  locked,
  reflow,
  zoom,
  allowXScroll,
  allowYScroll,
  boardElements,
  fullscreen,
  toggleFullscreen,
  autoHide,
  toggleAutoHide,
  railAutoHide,
  toggleRailAutoHide,
  trayVisible,
  toggleTray,
  showReportBugModal,
  exportingScreen,
  importingScreen,
  exportScreen,
  importScreen,
  isCollabGuest,
  collabSession,
  collabInviteOpen,
  shareHost,
  confirmClearOpen,
  confirmRemoveOpen,
  dashboards,
  activeWorkspace,
  addWidget,
  showHiddenWidgets,
  focusWidget,
  setGroupActiveTab,
  toggleLock,
  zoomCanvas,
  resetCanvasZoom,
  zoomToFit,
  toggleAllowXScroll,
  toggleAllowYScroll,
  onInsertBoardKind,
  startFromPalette,
  openHiggsfield,
  boardTools
}: CanvasMenuDeps) {
  return computed<ContextMenuItem[][]>(() => [
    [
      {
        label: t('widget.addWidget'),
        icon: 'i-lucide-plus',
        kbds: kbdsFor('add-widget'),
        disabled: locked.value,
        onSelect: () => addWidget(dashboard().id)
      },
      {
        label: t('widget.board.insert'),
        icon: 'i-lucide-shapes',
        disabled: locked.value,
        children: [
          ...BOARD_INSERT_MENU.flatMap(({ kind, icon }) => [
            {
              label: t(`widget.board.${kind}`),
              icon,
              onSelect: () => onInsertBoardKind(kind)
            },
            // Audio and PDF sit with the media but land as File widgets.
            ...(kind === 'video'
              ? [
                  { label: t('widget.paletteStarter.audio'), icon: 'i-lucide-music', onSelect: () => startFromPalette('audio') },
                  { label: t('widget.paletteStarter.pdf'), icon: 'i-lucide-file-type', onSelect: () => startFromPalette('pdf') }
                ]
              : [])
          ]),
          {
            label: t('widget.board.generateMenu'),
            icon: 'i-lucide-wand-sparkles',
            onSelect: () => openHiggsfield()
          }
        ]
      },
      {
        label: t('widget.hiddenWidgets.menu', { count: dashboard().widgets.filter((w) => w.hidden).length }),
        icon: 'i-lucide-eye-off',
        disabled: !dashboard().widgets.some((w) => w.hidden),
        children: [
          {
            label: t('widget.hiddenWidgets.showAll'),
            icon: 'i-lucide-eye',
            onSelect: () => { showHiddenWidgets(dashboard().id) }
          },
          ...dashboard().widgets.filter((w) => w.hidden).map((widget) => ({
            label: t('widget.hiddenWidgets.show', { title: widget.title }),
            icon: 'i-lucide-eye',
            onSelect: () => {
              const screen = dashboard()
              const current = screen.widgets.find((w) => w.id === widget.id)
              if (!current) return
              showHiddenWidgets(screen.id, [widget.id])
              // A tabbed member can still be covered by a different active tab.
              if (current.groupId) setGroupActiveTab(current.groupId, widget.id, screen.id)
              focusWidget(screen.id, widget.id)
            }
          }))
        ]
      },
      {
        label: locked.value ? t('widget.unlockDashboard') : t('widget.lockDashboard'),
        icon: locked.value ? 'i-lucide-lock-open' : 'i-lucide-lock',
        kbds: kbdsFor('toggle-lock'),
        onSelect: () => toggleLock(dashboard().id)
      }
    ],
    [
      // Zoom is a VIEW control, so it stays usable on a locked screen and while
      // reflowing it is simply absent — the phone stack has no zoom (see `zoom`).
      {
        label: t('widget.zoomIn'),
        icon: 'i-lucide-zoom-in',
        kbds: kbdsFor('canvas-zoom-in'),
        disabled: reflow.value || zoom.value >= CANVAS_ZOOM_MAX,
        onSelect: () => zoomCanvas(1, dashboard().id)
      },
      {
        label: t('widget.zoomOut'),
        icon: 'i-lucide-zoom-out',
        kbds: kbdsFor('canvas-zoom-out'),
        disabled: reflow.value || zoom.value <= CANVAS_ZOOM_MIN,
        onSelect: () => zoomCanvas(-1, dashboard().id)
      },
      {
        // Same three labels the WIDGET menu uses for its own zoom — one vocabulary
        // for "make this bigger", whichever "this" the menu was opened on.
        label: t('widget.resetZoom', { pct: Math.round(zoom.value * 100) }),
        icon: 'i-lucide-scan',
        kbds: kbdsFor('canvas-zoom-reset'),
        disabled: reflow.value || zoom.value === CANVAS_ZOOM_DEFAULT,
        onSelect: () => resetCanvasZoom(dashboard().id)
      },
      {
        label: t('widget.zoomToFit'),
        icon: 'i-lucide-maximize',
        disabled: reflow.value,
        onSelect: () => { zoomToFit() }
      }
    ],
    [
      // The board's own tools (see useBoardTools).
      {
        label: t('widget.board.find'),
        icon: 'i-lucide-search',
        kbds: ['meta', 'f'],
        disabled: reflow.value,
        onSelect: () => boardTools.openSearch()
      },
      {
        label: t('widget.board.pen'),
        icon: 'i-lucide-pen-line',
        type: 'checkbox' as const,
        checked: boardTools.penOn.value,
        disabled: locked.value || reflow.value,
        onSelect: () => boardTools.togglePen()
      },
      {
        label: t('widget.board.present'),
        icon: 'i-lucide-presentation',
        disabled: reflow.value || !boardElements.value.some((e) => e.kind === 'frame'),
        onSelect: () => { boardTools.startPresenting() }
      },
      {
        label: t('widget.board.minimap'),
        icon: 'i-lucide-map',
        type: 'checkbox' as const,
        checked: boardTools.minimapOn.value,
        disabled: reflow.value,
        onSelect: () => boardTools.toggleMinimap()
      },
      {
        label: t('widget.board.export'),
        icon: 'i-lucide-image-down',
        disabled: reflow.value || boardTools.exporting.value || (!dashboard().widgets.length && !boardElements.value.length),
        children: [
          { label: t('widget.board.exportPng'), icon: 'i-lucide-image', onSelect: () => { void boardTools.exportBoard('png') } },
          { label: t('widget.board.exportPdf'), icon: 'i-lucide-file-text', onSelect: () => { void boardTools.exportBoard('pdf') } }
        ]
      }
    ],
    [
      {
        label: t('widget.allowXScroll'),
        icon: 'i-lucide-unfold-horizontal',
        type: 'checkbox' as const,
        checked: allowXScroll.value,
        disabled: reflow.value,
        onSelect: () => toggleAllowXScroll(dashboard().id)
      },
      {
        label: t('widget.allowYScroll'),
        icon: 'i-lucide-unfold-vertical',
        type: 'checkbox' as const,
        checked: allowYScroll.value,
        disabled: reflow.value,
        onSelect: () => toggleAllowYScroll(dashboard().id)
      }
    ],
    [
      {
        label: t('header.fullscreen'),
        icon: 'i-lucide-maximize',
        type: 'checkbox' as const,
        checked: fullscreen.value,
        kbds: [...FULLSCREEN_KBDS],
        onSelect: () => { void toggleFullscreen() }
      },
      {
        label: t('header.autohideHeader'),
        icon: 'i-lucide-panel-top-dashed',
        type: 'checkbox' as const,
        checked: autoHide.value,
        kbds: kbdsFor('toggle-header-autohide'),
        onSelect: () => toggleAutoHide()
      },
      {
        label: t('header.autohideWorkspace'),
        icon: 'i-lucide-panel-left-dashed',
        type: 'checkbox' as const,
        checked: railAutoHide.value,
        kbds: kbdsFor('toggle-workspace-autohide'),
        onSelect: () => toggleRailAutoHide()
      },
      {
        label: t('header.showToolbar'),
        icon: 'i-lucide-sliders-horizontal',
        type: 'checkbox' as const,
        checked: trayVisible.value,
        kbds: kbdsFor('toggle-toolbar'),
        onSelect: () => toggleTray()
      }
    ],
    [
      // Down/up the whole screen as a folder — the canvas's counterpart to the Code
      // tab's per-widget source download, and the only door that carries EVERYTHING
      // (history, conversations, settings) rather than the runnable head a publish
      // carries. See app/screens/bundle.ts.
      {
        label: t('widget.bundle.export'),
        icon: 'i-lucide-folder-down',
        disabled: exportingScreen.value || (!dashboard().widgets.length && !boardElements.value.length),
        onSelect: () => { void exportScreen(dashboard()) }
      },
      {
        // Additive and never destructive: the file arrives as a NEW screen, so this
        // stays available on a LOCKED screen — the lock protects this canvas, and an
        // import does not touch it.
        label: t('widget.bundle.import'),
        icon: 'i-lucide-folder-up',
        disabled: importingScreen.value,
        onSelect: () => { void importScreen() }
      }
    ],
    [
      // Same Collaborate live… item as the screen-tab menu, parked with Publish
      // so the two sharing doors stay next to each other on the canvas too.
      ...(!isCollabGuest.value
        ? [{
            // Deliberately NOT disabled for a free account: the dialog it opens
            // shows the feature and routes to the plans. Only a locked screen
            // blocks it — going live on a screen nobody may edit is a contradiction.
            label: collabSession.value
              ? t('collab.manageCount', { count: collabSession.value.memberCount ?? 0 })
              : t('collab.action'),
            icon: 'i-lucide-users',
            disabled: !!dashboard().locked && !collabSession.value,
            onSelect: () => { collabInviteOpen.value = true }
          }]
        : []),
      {
        // Same ShareAssetModal the screen-tab / workspace-rail menus open.
        label: t('widget.publishScreen'),
        icon: 'i-lucide-share-2',
        disabled: !dashboard().widgets.length,
        onSelect: () => { void shareHost.shareLiveScreen(dashboard()) }
      },
      {
        label: t('widget.publishWorkspace'),
        icon: 'i-lucide-share-2',
        disabled: !activeWorkspace.value.dashboards.some((d) => d.widgets.length),
        onSelect: () => { void shareHost.shareLiveWorkspace(activeWorkspace.value) }
      }
    ],
    [
      {
        label: t('common.reportBug'),
        icon: 'i-lucide-bug',
        onSelect: () => showReportBugModal()
      },
      {
        label: t('widget.cleanDashboard'),
        icon: 'i-lucide-brush-cleaning',
        color: 'error',
        disabled: locked.value || !dashboard().widgets.length,
        onSelect: () => {
          confirmClearOpen.value = true
        }
      },
      {
        label: t('widget.closeScreen'),
        icon: 'i-lucide-x',
        color: 'error',
        // The last remaining screen can't be removed.
        disabled: dashboards.value.length <= 1,
        onSelect: () => {
          confirmRemoveOpen.value = true
        }
      }
    ]
  ])
}
