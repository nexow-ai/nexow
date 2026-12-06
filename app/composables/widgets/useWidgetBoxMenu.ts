// The right-click menu of a canvas widget box (WidgetBox) and the actions behind it,
// several of which the header buttons share: close, rerender, capture, share, post, sell,
// install. Takes the box's own state; the app-wide stores it reaches for itself.
import type { Ref } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import type { Widget } from '~/composables/widgets/useDashboards'
import { useDashboards } from '~/composables/widgets/useDashboards'
import type { useCanvasBox } from '~/composables/widgets/useCanvasBox'
import { useWidgetContentKinds } from '~/composables/widgets/useWidgetContentKinds'
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import { useWidgetFocus, type WidgetAction } from '~/composables/widgets/useWidgetFocus'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import type { TeleportTarget } from '~/composables/widgets/useWidgetTeleport'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import type { usePhoneWidgetBox } from '~/composables/phones/usePhoneWidgetBox'
import { notify } from '~/utils/notify'
import { useWidgetDownload } from '~/composables/widgets/useWidgetDownload'
import { getWidgetRecord } from '~/widgets/db'
import { versionFiles } from '~/widgets/files'

type CanvasBox = ReturnType<typeof useCanvasBox>
type PhoneBox = ReturnType<typeof usePhoneWidgetBox>

/** The box events the menu raises. */
interface WidgetBoxMenuEmit {
  (e: 'remove'): void
  (e: 'resetMobileHeight'): void
  (e: 'toggleFloating'): void
  (e: 'toggleHeader'): void
  (e: 'toggleHidden'): void
  (e: 'toggleLock'): void
  (e: 'update', patch: Partial<Widget>): void
}

export interface WidgetBoxMenuContext {
  props: Readonly<{ widget: Widget; locked?: boolean }>
  emit: WidgetBoxMenuEmit
  isLocked: Readonly<Ref<boolean>>
  isTiled: Readonly<Ref<boolean>>
  isPrompt: Readonly<Ref<boolean>>
  expanded: CanvasBox['expanded']
  fullscreen: CanvasBox['fullscreen']
  maximized: CanvasBox['maximized']
  isMinimized: CanvasBox['isMinimized']
  minimize: CanvasBox['minimize']
  toggleMaximize: CanvasBox['toggleMaximize']
  toggleFullscreen: CanvasBox['toggleFullscreen']
  toggleCollapse: CanvasBox['toggleCollapse']
  toggleTile: CanvasBox['toggleTile']
  toggleEdit: () => void
  commitTeleport: (target: TeleportTarget) => boolean
  startLinking: () => void
  startGroupSelect: () => void
  startJoining: () => void
  phoneId: PhoneBox['phoneId']
  phoneCloseOpen: PhoneBox['phoneCloseOpen']
  phoneSection: PhoneBox['phoneSection']
  /** The header, for Rename. */
  headerRef: Ref<{ startRename: () => void } | null>
}

export function useWidgetBoxMenu(x: WidgetBoxMenuContext) {
  const {
    props, emit, isLocked, isTiled, isPrompt, expanded, fullscreen, maximized, isMinimized, minimize, toggleMaximize, toggleFullscreen, toggleCollapse, toggleTile, toggleEdit, commitTeleport, startLinking, startGroupSelect, startJoining, phoneId, phoneCloseOpen, phoneSection, headerRef
  } = x
  const { t } = useI18n({ useScope: 'global' })
  const { show: showReportBugModal } = useReportBugModal()
  const canvas = useCanvasContext()
  const { dashboards, workspaces, activeId, activeWorkspaceId, deployFromWidget } = useDashboards()
  const contentKinds = useWidgetContentKinds()
  const { kbdsFor } = useShortcutConfig()
  const { registerHandler, unregisterHandler } = useWidgetFocus()

  function requestRemove() {
    // A phone box: closing it is not deleting the phone, so ask which was meant.
    if (phoneId.value) {
      phoneCloseOpen.value = true
      return
    }
    emit('remove')
  }

  // Re-boot this widget's sandbox with its current code (header button + menu).
  // Only meaningful while the runtime is on screen — in prompt view there is no
  // iframe to restart.
  const { rerender } = useWidgetRerender()
  function rerenderWidget() {
    if (isPrompt.value) return
    rerender(props.widget.id)
  }

  // "Download image": rasterize the running widget to a PNG at the current zoom
  // (the capture happens inside the sandboxed iframe — see useWidgetCapture).
  const capture = useWidgetCapture()
  const { updateThumbnailFor } = useWidgetThumbnails()
  async function updateThumbnail() {
    const ok = await updateThumbnailFor(props.widget.id).catch(() => false)
    notify(ok
      ? { level: 'success', title: t('widget.updateThumbnail') }
      : { level: 'error', title: t('widget.downloadImageError') })
  }
  async function copyImage() {
    try {
      const { dataUrl } = await capture.snapshotWidget({ id: props.widget.id })
      const blob = await (await fetch(dataUrl)).blob()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      notify({ level: 'success', title: t('widget.copyImageDone') })
    } catch {
      notify({ level: 'error', title: t('widget.downloadImageError') })
    }
  }
  async function downloadImage() {
    try {
      await capture.downloadWidget({ id: props.widget.id, title: props.widget.title })
    } catch {
      notify({ level: 'error', title: t('widget.downloadImageError') })
    }
  }

  // "Send image / data to Copilot": forward a screenshot or the widget's host-visible
  // state into the Copilot chat (see useCopilot). The helpers open the panel, stage
  // the attachment and toast the result.
  const copilot = useCopilot()
  function sendImageToCopilot() {
    void copilot.sendWidgetImage({ id: props.widget.id, title: props.widget.title })
  }
  function sendDataToCopilot() {
    void copilot.sendWidgetData({ id: props.widget.id, title: props.widget.title })
  }

  // "Send image / data to new post": forward a screenshot or the widget's host-visible
  // state into the Community composer (see useCommunityCompose). Opens the panel,
  // stages the draft and toasts the result.
  const compose = useCommunityCompose()

  // The two publish doors in the header: the community icon posts the widget to the
  // feed for free (the community post modal), the marketplace icon sells it (the Sell
  // dialog). Two buttons, two modals, each opening at once, rather than one dialog
  // that first asks which and makes the author wait for a thumbnail before it does.
  const shareHost = useShareHost()

  function postToCommunity() {
    void shareHost.shareCanvasCommunity({ id: props.widget.id, title: props.widget.title })
  }

  function sellOnMarketplace() {
    void shareHost.shareCanvasWidget({ id: props.widget.id, title: props.widget.title })
  }

  // "Send privately" (0156): this widget to one person, as a DM. Nothing is posted,
  // so — like the rest of Share — it stays available on a locked widget.
  const widgetInstall = useWidgetInstall()
  const homeWidget = useHomeWidgetPreview()
  function installAsApp(): void {
    widgetInstall.start({ widgetId: props.widget.id, title: props.widget.title })
  }
  const sendPrivately = useSendWidgetPrivately()
  function sendWidgetPrivately() {
    sendPrivately.start({ id: props.widget.id, title: props.widget.title })
  }

  // A link that lands on this exact box: the right workspace, the right screen, and
  // this widget highlighted on arrival.
  const { copyCanvasLink } = useCanvasLink()
  const boards = useDashboards()

  function copyWidgetLink() {
    const screen = boards.activeDashboard.value
    void copyCanvasLink(
      boards.activeWorkspaceIndex.value + 1,
      screen ? boards.activeIndex.value + 1 : null,
      props.widget.title
    )
  }

  function sendImageToPost() {
    void compose.sendWidgetImage({ id: props.widget.id, title: props.widget.title })
  }
  function sendDataToPost() {
    void compose.sendWidgetData({ id: props.widget.id, title: props.widget.title })
  }

  // The two Share-section hand-off pairs; the screenshot items need a running iframe
  // (dropped in prompt mode, like Download image), while data reads persisted state
  // and works either way.
  const copilotGroup = computed<ContextMenuItem[]>(() => [
    {
      label: t('widget.sendImageToCopilot'),
      icon: COPILOT_ICON,
      disabled: isPrompt.value,
      onSelect: sendImageToCopilot
    },
    {
      label: t('widget.sendDataToCopilot'),
      icon: 'i-lucide-braces',
      onSelect: sendDataToCopilot
    }
  ])

  const postGroup = computed<ContextMenuItem[]>(() => [
    {
      label: t('widget.sendImageToPost'),
      icon: COMMUNITY_ICON,
      disabled: isPrompt.value,
      onSelect: sendImageToPost
    },
    {
      label: t('widget.sendDataToPost'),
      icon: 'i-lucide-braces',
      onSelect: sendDataToPost
    }
  ])

  // Interior zoom (scales the running content, not the box). Stepped from the
  // context menu and persisted on the widget; clamped so content never collapses
  // or runs away off the visible area.
  const ZOOM_MIN = 0.5
  const ZOOM_MAX = 2
  const ZOOM_STEP = 0.1
  const contentZoom = computed(() => props.widget.contentZoom ?? 1)

  function setZoom(z: number) {
    // Round to whole percents so 0.1 steps don't drift into float noise.
    const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100))
    emit('update', { contentZoom: clamped })
  }

  // "Zoom" section — the interior zoom steppers as a flyout. They no-op while the
  // dashboard is locked (updateWidget is a no-op there), so the whole section is
  // dropped in that case — a widget-only lock still allows zoom. The row itself
  // reports the current level once zoomed, since the reset item (which used to)
  // now sits one level down.
  const zoomSection = computed<ContextMenuItem | null>(() => {
    if (props.locked) return null
    const z = contentZoom.value
    const pct = Math.round(z * 100)
    return {
      label: z !== 1 ? t('widget.menu.zoomAt', { pct }) : t('widget.menu.zoom'),
      icon: 'i-lucide-zoom-in',
      children: [
        {
          label: t('widget.zoomIn'),
          icon: 'i-lucide-zoom-in',
          keepOpen: true,
          kbds: kbdsFor('canvas-zoom-in'),
          disabled: isTiled.value || z >= ZOOM_MAX,
          onSelect: () => setZoom(z + ZOOM_STEP)
        },
        {
          label: t('widget.zoomOut'),
          icon: 'i-lucide-zoom-out',
          keepOpen: true,
          kbds: kbdsFor('canvas-zoom-out'),
          disabled: isTiled.value || z <= ZOOM_MIN,
          onSelect: () => setZoom(z - ZOOM_STEP)
        },
        // Reset only appears once zoomed, and reports the current level.
        ...(z !== 1
          ? [
              {
                label: t('widget.resetZoom', { pct }),
                icon: 'i-lucide-rotate-ccw',
                kbds: kbdsFor('canvas-zoom-reset'),
                onSelect: () => setZoom(1)
              }
            ]
          : [])
      ] as ContextMenuItem[]
    }
  })

  // "Move to…" flyout — the keyboard/menu twin of the drag-onto-the-chrome gesture,
  // for anyone who'd rather not drag (or whose target screen is behind the "+N"
  // overflow). Screens of THIS workspace first, then the other workspaces (each
  // landing on whichever of its screens this window last had open). Locked screens
  // are dropped: moveWidgetToScreen refuses them, so offering them would lie.
  const moveTargetGroups = computed<ContextMenuItem[][]>(() => {
    const groups: ContextMenuItem[][] = []
    const screens: ContextMenuItem[] = dashboards.value
      .filter((d) => d.id !== activeId.value && !d.locked)
      .map((d) => ({
        label: d.name,
        icon: 'i-lucide-monitor',
        onSelect: () => { commitTeleport({ kind: 'screen', targetId: d.id }) }
      }))
    if (screens.length) groups.push(screens)

    const others: ContextMenuItem[] = workspaces.value
      .filter((w) => w.id !== activeWorkspaceId.value)
      .map((w) => ({
        label: w.name,
        icon: 'i-lucide-layers',
        onSelect: () => { commitTeleport({ kind: 'workspace', targetId: w.id }) }
      }))
    if (others.length) groups.push(others)

    return groups
  })

  // Per-widget lock — hidden while the dashboard owns the lock; pinned to the top
  // of the context menu when available.
  const lockMenuItem = computed<ContextMenuItem | null>(() => {
    if (props.locked) return null
    return {
      label: props.widget.locked ? t('widget.unlockWidget') : t('widget.lockWidget'),
      icon: props.widget.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
      kbds: kbdsFor('toggle-widget-lock'),
      onSelect: () => emit('toggleLock')
    }
  })

  // Window mode — a free widget can sit on top of the tiling and be dragged
  // without the drop shoving everyone else. Hidden on a locked box (it can't
  // move) and on a group member (the group owns the layout).
  const floatMenuItem = computed<ContextMenuItem | null>(() => {
    if (isLocked.value || props.widget.groupId) return null
    return {
      type: 'checkbox' as const,
      label: t('widget.floatAsWindow'),
      icon: 'i-lucide-app-window',
      checked: !!props.widget.floating,
      onSelect: () => emit('toggleFloating')
    }
  })

  /**
   * Run an action that only makes sense on a widget you can see, opening the tile
   * first if it is parked.
   *
   * Without this, "Edit widget" from a tile's context menu flips the view mode
   * behind a collapsed square and looks like a dead menu entry — the body is
   * unmounted, so nothing on screen changes.
   */
  function withBody(action: () => void) {
    return () => {
      if (isTiled.value) toggleTile()
      action()
    }
  }

  // The body (and its focus handler) unmounts while tiled. Keep a thin handler so
  // Collapse/Open (and the other withBody actions) still work from the keyboard.
  function handleTiledShortcut(action: WidgetAction) {
    switch (action) {
      case 'toggle-tile':
        if (!isLocked.value) toggleTile()
        break
      case 'toggle-collapse':
        if (!isLocked.value) toggleCollapse()
        break
      case 'toggle-maximize':
        withBody(toggleMaximize)()
        break
      case 'toggle-fullscreen':
        withBody(toggleFullscreen)()
        break
      case 'toggle-edit':
        if (!isLocked.value) withBody(() => toggleEdit())()
        break
      case 'toggle-header':
        withBody(() => emit('toggleHeader'))()
        break
      case 'toggle-lock':
        if (!props.locked) emit('toggleLock')
        break
      case 'remove':
        if (!isLocked.value) requestRemove()
        break
      // Minimize is a no-op on a tile (already as small as the box goes).
    }
  }

  watch(
    isTiled,
    (tiled) => {
      if (tiled) registerHandler(props.widget.id, handleTiledShortcut)
      // Untile: WidgetsView remounts and reclaims the handler in onMounted.
    },
    { flush: 'post', immediate: true }
  )

  onBeforeUnmount(() => {
    if (isTiled.value) unregisterHandler(props.widget.id)
  })

  // Right-click menu — mirrors every header control plus the per-widget lock /
  // header toggles. The flat list had grown past twenty rows, so everything but
  // the everyday actions (lock, edit, move, rerender, close) now lives one level
  // down in a section flyout, grouped by what it does. UiContextMenu renders
  // `children` one level deep — which is why "Move to…" (itself a flyout of
  // screens and workspaces) stays a top-level row rather than nesting under one.

  // "Combine…" — Wire / Group / Join. Only with another top-level box to pair with.
  const combineSection = computed<ContextMenuItem | null>(() => {
    if (canvas.topLevelItems.value.length <= 1) return null
    return {
      label: t('widget.menu.combine'),
      icon: 'i-lucide-combine',
      children: [
        { label: t('widget.linkTo'), icon: 'i-lucide-link', onSelect: startLinking },
        { label: t('widget.groupWith'), icon: 'i-lucide-group', onSelect: startGroupSelect },
        { label: t('widget.joinWith'), icon: 'i-lucide-columns-3', onSelect: startJoining }
      ]
    }
  })

  // "View" — how the box shows on the canvas: its size (tile / minimize /
  // maximize / fullscreen) and its chrome (header, hidden). Same rows on a locked widget minus
  // the size changes it refuses.
  const viewSection = computed<ContextMenuItem>(() => {
    const size: ContextMenuItem[] = [
      ...(isLocked.value
        ? []
        : [
            {
              label: isTiled.value ? t('widget.openTile') : t('widget.collapseToTile'),
              icon: isTiled.value ? 'i-lucide-expand' : 'i-lucide-minimize',
              kbds: kbdsFor('toggle-tile'),
              onSelect: toggleTile
            },
            {
              label: t('widget.minimize'),
              icon: 'i-lucide-minimize-2',
              // A tile is already as small as the box goes; halving it again would
              // just shrink the icon.
              disabled: isTiled.value || (!expanded.value && isMinimized.value),
              kbds: kbdsFor('minimize-widget'),
              onSelect: minimize
            }
          ]),
      // Only while the canvas is a phone stack, and only once this box actually
      // carries a phone-side height: drops the override so it follows the desktop
      // layout again. Without it a small-screen resize is a one-way door — the
      // desktop rect it diverged from is invisible from here.
      ...(!isLocked.value && canvas.reflow.value && props.widget.mobileFh != null
        ? [
            {
              label: t('widget.resetMobileHeight'),
              icon: 'i-lucide-rotate-ccw',
              onSelect: () => emit('resetMobileHeight')
            }
          ]
        : []),
      {
        label: maximized.value ? t('widget.restore') : t('widget.maximize'),
        icon: maximized.value ? 'i-lucide-shrink' : 'i-lucide-maximize-2',
        kbds: kbdsFor('toggle-maximize'),
        onSelect: withBody(toggleMaximize)
      },
      {
        label: fullscreen.value ? t('widget.restore') : t('widget.fullscreen'),
        icon: fullscreen.value ? 'i-lucide-shrink' : 'i-lucide-maximize',
        kbds: kbdsFor('toggle-widget-fullscreen'),
        onSelect: withBody(toggleFullscreen)
      }
    ]
    const chrome: ContextMenuItem[] = [
      {
        label: props.widget.headerHidden ? t('widget.showHeader') : t('widget.hideHeader'),
        icon: props.widget.headerHidden ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed',
        kbds: kbdsFor('toggle-header'),
        onSelect: withBody(() => emit('toggleHeader'))
      },
      // Hide from canvas — free widgets only (group members are laid out by their
      // group; hiding one would leave a hole in its mosaic). Unhide lives on the
      // library's On-canvas row, since a hidden widget can't be right-clicked.
      ...(props.widget.groupId
        ? []
        : [
            {
              label: t('widget.hideFromCanvas'),
              icon: 'i-lucide-eye-off',
              onSelect: () => emit('toggleHidden')
            }
          ])
    ]
    return {
      label: t('widget.menu.view'),
      icon: 'i-lucide-app-window',
      children: [size, chrome]
    }
  })

  // "Turn into panel" — fork this widget (versions + chat + thumbnail) into a new
  // custom side panel. The panel count is plan-gated (~/billing/panelTiers); the
  // blocked path follows the web-embed idiom: promo toast + "See plans".
  const customPanels = useCustomPanels()
  const dataCollaboration = useWidgetDataCollaboration()

  async function turnIntoPanel() {
    const res = await customPanels.createFromWidget({ id: props.widget.id, title: props.widget.title })
    if (res === 'limit') {
      notify({
        level: 'info',
        kind: 'promo',
        title: t('widget.toPanel.lockedTitle'),
        description: t('widget.toPanel.lockedBody', { count: customPanels.limit.value }),
        force: true,
        actions: [{ label: t('widget.toPanel.seePlans'), onClick: () => customPanels.promptUpgrade() }]
      })
    }
    else if (res === 'empty') {
      notify({ level: 'warn', title: t('widget.toPanel.empty'), force: true })
    }
    else if (res === 'error') {
      notify({ level: 'error', title: t('widget.toPanel.error'), force: true })
    }
  }

  // "Share" — everything that carries the widget somewhere else: its link and a
  // screenshot, then the Copilot and community hand-offs. None of it mutates the
  // widget, so the section is identical on a locked one. (Not "Publish": that is
  // the marketplace/community listing, a header action of its own.)
  const shareSection = computed<ContextMenuItem>(() => ({
    label: t('widget.menu.share'),
    icon: 'i-lucide-forward',
    children: [
      [
        {
          // `/?x=…&y=…&widget=…` — the deepest the canvas goes. Available on
          // locked widgets too: pointing at something is not editing it.
          label: t('common.copyLink'),
          icon: 'i-lucide-link-2',
          onSelect: copyWidgetLink
        },
        {
          // To one person, by message — the server snapshots the active version.
          label: t('widget.sendPrivately.menu'),
          icon: 'i-lucide-lock',
          onSelect: sendWidgetPrivately
        },
        // Its own app on any device. Like the rest of this section it doesn't change the widget's
        // code, so a locked one offers it too. A shared screen's widgets can't: see isOffered.
        ...(widgetInstall.isOffered(props.widget.id)
          ? [{
              label: t('widget.install.menu'),
              icon: 'i-lucide-monitor-smartphone',
              onSelect: installAsApp
            }]
          : []),
        // What it will look like on the owner's phone home screen, and how to add it.
        // Offered where an install is: a shared screen's widgets aren't the owner's.
        ...(widgetInstall.isOffered(props.widget.id)
          ? [{
              label: t('widget.homeWidget.menu'),
              icon: 'i-lucide-layout-grid',
              onSelect: () => homeWidget.start({ widgetId: props.widget.id, title: props.widget.title })
            }]
          : []),
        {
          // Needs a running iframe (dropped in prompt mode) and a real box (a tile
          // has nothing worth capturing).
          label: t('widget.downloadImage'),
          icon: 'i-lucide-image-down',
          disabled: isPrompt.value || isTiled.value,
          onSelect: downloadImage
        }
      ],
      copilotGroup.value,
      postGroup.value
    ]
  }))

  // Duplicate / Rename / Export — the widget-as-a-thing actions in the context menu.
  const { download: downloadWidget } = useWidgetDownload()
  async function exportWidget() {
    const rec = await getWidgetRecord(props.widget.id)
    const active = rec?.versions.find((v) => v.id === rec.activeVersionId)
    if (!active) return
    await downloadWidget(versionFiles(active), props.widget.title)
  }

  const menuItems = computed<ContextMenuItem[][]>(() => {
    const main: ContextMenuItem[] = []
    if (lockMenuItem.value) main.push(lockMenuItem.value)

    // A locked widget is read-only: no prompt editing, moving, combining or removal.
    if (!isLocked.value) {
      main.push({
        label: isPrompt.value ? t('widget.showWidget') : t('widget.editPrompt'),
        icon: isPrompt.value ? 'i-lucide-layout-dashboard' : 'i-lucide-message-square',
        kbds: kbdsFor('toggle-edit'),
        onSelect: withBody(() => toggleEdit())
      })
      // Only when there is somewhere to move to (single screen, single workspace →
      // an empty flyout would just be a dead end).
      if (moveTargetGroups.value.length) {
        main.push({
          label: t('widget.moveTo'),
          icon: 'i-lucide-corner-up-right',
          children: moveTargetGroups.value
        })
      }
      if (combineSection.value) main.push(combineSection.value)
      main.push({ label: t('widget.menu.duplicate'), icon: 'i-lucide-copy', onSelect: () => { void deployFromWidget(props.widget.id) } })
      // Rename edits the header title in place, so it needs the header on screen.
      if (!isTiled.value && (props.widget.collapsed || !props.widget.headerHidden)) {
        main.push({ label: t('widget.menu.rename'), icon: 'i-lucide-pencil', onSelect: () => headerRef.value?.startRename() })
      }
    }
    if (contentKinds.isCode(props.widget.id)) {
      main.push({ label: t('widget.menu.export'), icon: 'i-lucide-folder-down', onSelect: () => { void exportWidget() } })
    }

    // No "Collapse to title" in the menu any more — the View section's "Collapse to
    // tile" is the one kept (the toggle-collapse shortcut still works). A box that IS
    // collapsed still gets its way back out.
    if (props.widget.collapsed) main.push({ label: t('widget.expandTitle'), icon: 'i-lucide-panel-top', disabled: isLocked.value, onSelect: toggleCollapse })
    main.push({ label: t('widget.dataCollab.inviteTitle'), icon: 'i-lucide-user-round-plus', onSelect: () => { dataCollaboration.invite.value = { widgetId: props.widget.id, title: props.widget.title } } })
    main.push(viewSection.value)
    if (phoneSection.value) main.push(phoneSection.value)
    // Interior zoom only scales the hidden sandbox under a phone's stream.
    if (zoomSection.value && !phoneSection.value) main.push(zoomSection.value)
    // Fork this widget (history included) into a custom side panel. Creates a NEW
    // entity and never touches this one, so — like Share — it stays available on a
    // locked widget. The lock icon flags a full plan quota; selecting it then
    // raises the upgrade promo instead of silently failing.
    if (!customPanels.suggestionHidden(props.widget.id)) main.push({
      label: t('widget.toPanel.menu'),
      icon: customPanels.atLimit.value ? 'i-lucide-lock' : 'i-lucide-panel-right',
      onSelect: () => { void turnIntoPanel() }
    })
    main.push({
      label: t(customPanels.suggestionHidden(props.widget.id) ? 'widget.toPanel.showSuggestion' : 'widget.toPanel.hideSuggestion'),
      icon: 'i-lucide-eye-off',
      onSelect: () => customPanels.suggestionHidden(props.widget.id) ? customPanels.showSuggestion(props.widget.id) : customPanels.hideSuggestion(props.widget.id)
    })
    // Non-destructive, so it stays available on a locked widget too.
    main.push({
      label: t('widget.rerender'),
      icon: 'i-lucide-refresh-cw',
      disabled: isPrompt.value,
      onSelect: withBody(rerenderWidget)
    })
    if (floatMenuItem.value) main.push(floatMenuItem.value)

    const footer: ContextMenuItem[] = [
      {
        label: t('common.reportBug'),
        icon: 'i-lucide-bug',
        onSelect: () => showReportBugModal()
      }
    ]
    if (!isLocked.value) {
      footer.push({
        label: t('widget.closeWidget'),
        icon: 'i-lucide-x',
        color: 'error',
        kbds: kbdsFor('remove-widget'),
        onSelect: requestRemove
      })
    }

    return [main, [shareSection.value], footer]
  })

  return { requestRemove, rerenderWidget, updateThumbnail, copyImage, downloadImage, installAsApp, postToCommunity, sellOnMarketplace, sendImageToPost, sendWidgetPrivately, menuItems }
}
