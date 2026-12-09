<script setup lang="ts">
// The widget's drag-handle header bar: inline-editable title plus the hover
// controls (capture, publish, maximize, lock/remove). Collapses to zero height
// (rather than unmounting) so show/hide animates while the body grows to fill.
// Pure chrome — every action bubbles to WidgetBox, which owns the widget state.
// The builder's editor tabs and the APP badge live in the widget's footer
// (DashboardWidgetBoxFooter) — all but Chat, which also leads the hover controls
// here: the one tab people reach for from the title bar.
//
// Which pieces the bar actually carries is a user setting (useWidgetHeaderItems),
// flipped from the two chrome clusters' own right-click menu — the same move as
// right-clicking the header's panel-button strip. The title between them keeps
// bubbling its right-click to WidgetBox, so the widget menu stays where it was.
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import { isRecordingWidget } from '~/composables/ui-chrome/useScreenRecorder'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'
import { useWidgetHeaderItems, useWidgetHeaderMenuItems } from '~/composables/widgets/useWidgetHeaderItems'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetContentKinds } from '~/composables/widgets/useWidgetContentKinds'
import type { WidgetHeaderMenuGroup } from '~/components/dashboard/DashboardWidgetHeaderMenu.vue'

const props = defineProps<{
  widgetId: string
  title: string
  headerHidden?: boolean
  isLocked: boolean
  maximized: boolean
  fullscreen?: boolean
  collapsed?: boolean
  minimized?: boolean
  isPrompt: boolean
  widgetLocked?: boolean
  dashboardLocked?: boolean
  /** Enabled Wires whose other end isn't on this screen — pill + jump menu,
   *  leading the control cluster (no canvas line to draw to). */
  offScreenLinks?: OffScreenLinkEntry[]
}>()

const emit = defineEmits<{
  pointerdown: [e: PointerEvent]
  rename: [title: string]
  minimize: []
  collapseToTile: []
  expandTitle: []
  toggleMaximize: []
  toggleFullscreen: []
  rerender: []
  /** The community icon: post it to the feed, free. */
  postCommunity: []
  /** The marketplace icon: list it for a price. */
  sell: []
  sendPrivately: []
  updateThumbnail: []
  installApp: []
  remove: []
  toggleLock: []
  jumpOffScreen: [entry: OffScreenLinkEntry]
  screenshot: []
  shareImage: []
}>()

const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

// Per-piece show/hide, app-wide. `shows()` gates every optional bit of the bar.
const { isVisible: isShown } = useWidgetHeaderItems()
// A brand-new (empty) widget has nothing to capture, publish or re-run — the welcome
// hero is all it shows, so those buttons stay away until it has content.
const EMPTY_HIDDEN = new Set(['capture', 'publish', 'rerender'])
const contentKindsForShows = useWidgetContentKinds()
function shows(id: Parameters<typeof isShown>[0]): boolean {
  if (EMPTY_HIDDEN.has(id) && contentKindsForShows.kindOf(props.widgetId) === 'empty') return false
  // Publishing (community / marketplace / send) is for real widgets only — not a
  // website, phone, PC, sheet, doc, photo, camera or media starter.
  if (id === 'publish' && contentKindsForShows.kindOf(props.widgetId) !== 'code') return false
  return isShown(id)
}

const { headerItemGroups } = useWidgetHeaderMenuItems()

// "Guardar en la biblioteca": a saved card of what the widget shows now. Programs only —
// a website, phone or photo starter has no versions to keep.
const { saveToLibrary, savingWidgetId } = useSaveCanvasWidget()

// The chrome menu shares the app-wide overlay slot, so opening it closes the
// widget/canvas/tab menu and vice versa (see useOverlayContextMenu).
const chromeMenu = useScopedOverlayContextMenu(() => `widget-header:${props.widgetId}`)

function onChromeContextMenu(e: MouseEvent) {
  chromeMenu.show(e.clientX, e.clientY)
}

/** A take pointed at this widget promotes its control out of the hover cluster. */
const recordingHere = computed(() => isRecordingWidget(props.widgetId))

// Chat — the builder's first tab, also here at the head of the hover controls. Same
// toggle as the footer's: it opens the chat, and from the open chat it goes back to the
// running widget.
// Only a CODE widget has a chat worth a button. A starter's edit view is its own editor
// (the phone's settings, the website address, the file editor), so the button opens that
// and says so. A photo, camera, desktop or empty widget has none — its edit view is the
// builder, reachable from the menu or the shortcut to start over — so no button, unless
// that view is open: then it stays, as the way back.
const editorTabs = useWidgetEditorTab()
const contentKinds = useWidgetContentKinds()
const generation = useWidgetGeneration(props.widgetId)
const chat = computed(() => {
  switch (contentKinds.editorOf(props.widgetId)) {
    case 'phone': return { icon: 'i-lucide-smartphone', label: t('phones.editor.open') }
    case 'embed': return { icon: 'i-lucide-link', label: t('widget.embedEditTitle') }
    case 'file': return { icon: 'i-lucide-file-pen-line', label: t('files.widgetEditor.title') }
    default: return { icon: 'i-lucide-message-square', label: t('widget.tabs.prompt') }
  }
})
// The context menu's "Rename" opens this title's inline editor.
const titleLabel = ref<{ start: () => void } | null>(null)
defineExpose({ startRename: () => titleLabel.value?.start() })

const chatOpen = computed(() => props.isPrompt && editorTabs.get(props.widgetId) === 'prompt')
/** The button is worth showing: the widget has an editor, or its edit view is open. */
// No way "back" to a widget that does not exist yet: while the first version is being
// built the chat/edit toggle stays away too.
const firstBuild = computed(() => generation.generating.value && contentKinds.kindOf(props.widgetId) === 'empty')
const hasChat = computed(() => !props.isLocked && !firstBuild.value && shows('chat') && (!!contentKinds.editorOf(props.widgetId) || chatOpen.value))

function openChat() {
  editorTabs.open(props.widgetId, 'prompt')
}

// True when the trailing cluster would render nothing at all — every control
// hidden and no live status mark. A hidden button can't be right-clicked, so the
// bar then shows a faint stub instead: the same escape hatch the panel strip
// keeps when its own buttons have all been switched off.
const trailingEmpty = computed(() => {
  const editable = !props.isLocked
  return ![
    !!props.offScreenLinks?.length && shows('offScreenLinks'),
    recordingHere.value,
    hasChat.value,
    !recordingHere.value && shows('capture'),
    shows('publish'),
    shows('rerender'),
    editable && shows('tile'),
    editable && shows('minimize'),
    shows('maximize'),
    shows('fullscreen'),
    shows('close') && (editable || (!!props.widgetLocked && !props.dashboardLocked))
  ].some(Boolean)
})

const offScreenMenuOpen = ref(false)
const overflowOpen = ref(false)
// The capture popover is teleported out of the box, so the pointer leaves `group` while it
// is used; keep the hover cluster (its trigger) mounted-visible or the popover dies.
const captureOpen = ref(false)

function jumpToLink(entry: OffScreenLinkEntry) {
  offScreenMenuOpen.value = false
  emit('jumpOffScreen', entry)
}

// Rerender: spin the icon for one turn so the click reads as "it restarted",
// even when the widget repaints identically.
const spinning = ref(false)
let spinTimer: ReturnType<typeof setTimeout> | null = null

function onRerender() {
  emit('rerender')
  spinning.value = true
  if (spinTimer) clearTimeout(spinTimer)
  spinTimer = setTimeout(() => { spinning.value = false; spinTimer = null }, 620)
}

onBeforeUnmount(() => {
  if (spinTimer) clearTimeout(spinTimer)
  if (armIdle != null) cancelArm()
})

// The hover-action cluster is `display: none` at rest (shown by hover, focus or a coarse
// pointer), yet it is ~16 Nuxt UI components per widget — UButton + UTooltip for each action —
// that every box mounts during boot and every screen switch (~70-150ms per widget header in the
// test/perf boot trace; tailwind-variants and UButton setup lead the self-time). Mount it when it
// can be seen instead: on the header's first pointer/focus contact, immediately for touch, and
// otherwise in an idle slice AFTER the boot paint so keyboard/shortcut paths never wait on it.
const actionsArmed = ref(false)
let armIdle: number | ReturnType<typeof setTimeout> | null = null
function arm() {
  actionsArmed.value = true
  if (armIdle != null) cancelArm()
}
function cancelArm() {
  if (typeof cancelIdleCallback === 'function' && typeof armIdle === 'number') cancelIdleCallback(armIdle)
  else if (armIdle != null) clearTimeout(armIdle as ReturnType<typeof setTimeout>)
  armIdle = null
}
const headerEl = ref<HTMLElement | null>(null)
onMounted(() => {
  if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) { arm(); return }
  // A header on a canvas nobody is looking at (an inactive workspace/screen) skips the idle arm:
  // ~38ms of component setup per header for buttons that cannot be seen. Hover and focus still arm.
  // Only the VISIBLE canvas carries `data-active="true"` (the others have no attribute), and it is
  // set after the boxes mount — so the check happens when the idle slice RUNS, not at mount.
  const armIfVisible = () => {
    const canvas = headerEl.value?.closest('[data-nexow-dashboard-canvas]')
    if (canvas && canvas.getAttribute('data-active') !== 'true') { armIdle = null; return }
    arm()
  }
  if (typeof requestIdleCallback === 'function') armIdle = requestIdleCallback(armIfVisible, { timeout: 8000 })
  else armIdle = setTimeout(arm, 2000)
})

const showOverflowCapture = computed(() => !recordingHere.value && shows('capture'))

const overflowGroups = computed<WidgetHeaderMenuGroup[]>(() => {
  const editable = !props.isLocked
  const groups: WidgetHeaderMenuGroup[] = []

  const actions = [
    ...(hasChat.value
      ? [{
          id: 'chat',
          icon: chat.value.icon,
          label: chat.value.label,
          kbds: kbdsFor('toggle-edit'),
          active: chatOpen.value,
          onSelect: openChat
        }]
      : []),
    ...(shows('publish')
      ? [{
          // Two doors, never one dialog asking which: free to the community, or
          // for a price on the Marketplace.
          id: 'postCommunity',
          icon: COMMUNITY_ICON,
          label: t('widget.publishDoors.post'),
          onSelect: () => emit('postCommunity')
        }, {
          id: 'sell',
          icon: 'i-lucide-store',
          label: t('widget.publishDoors.sell'),
          onSelect: () => emit('sell')
        }, {
          // Beside the publish doors: the other way a widget leaves the account, to
          // one person instead of everyone.
          id: 'sendPrivately',
          icon: 'i-lucide-lock',
          label: t('widget.sendPrivately.menu'),
          onSelect: () => emit('sendPrivately')
        }, {
          id: 'installApp',
          icon: 'i-lucide-monitor-smartphone',
          label: t('widget.install.menu'),
          onSelect: () => emit('installApp')
        }]
      : []),
    ...(contentKindsForShows.isCode(props.widgetId)
      ? [{
          id: 'saveToLibrary',
          icon: 'i-lucide-bookmark-plus',
          label: t('library.saveFromCanvas.action'),
          disabled: savingWidgetId.value === props.widgetId,
          onSelect: () => { void saveToLibrary(props.widgetId, props.title) }
        }]
      : []),
    ...(shows('rerender')
      ? [{
          id: 'rerender',
          icon: 'i-lucide-refresh-cw',
          label: t('widget.rerender'),
          spinning: spinning.value,
          disabled: props.isPrompt,
          onSelect: onRerender
        }]
      : [])
  ]
  if (actions.length) groups.push({ id: 'actions', items: actions })

  const windowItems = [
    ...(editable && shows('tile')
      ? [{
          id: 'tile',
          icon: 'i-lucide-minimize',
          label: t('widget.collapseToTile'),
          kbds: kbdsFor('toggle-tile'),
          onSelect: () => emit('collapseToTile')
        }]
      : []),
    ...(editable && shows('minimize')
      ? [{
          id: 'minimize',
          icon: 'i-lucide-minimize-2',
          label: t('widget.minimize'),
          kbds: kbdsFor('minimize-widget'),
          disabled: !props.maximized && !props.fullscreen && !!props.minimized,
          onSelect: () => emit('minimize')
        }]
      : []),
    ...(shows('maximize')
      ? [{
          id: 'maximize',
          icon: props.maximized ? 'i-lucide-shrink' : 'i-lucide-maximize-2',
          label: props.maximized ? t('widget.restore') : t('widget.maximize'),
          kbds: kbdsFor('toggle-maximize'),
          onSelect: () => emit('toggleMaximize')
        }]
      : []),
    ...(shows('fullscreen')
      ? [{
          id: 'fullscreen',
          icon: props.fullscreen ? 'i-lucide-shrink' : 'i-lucide-maximize',
          label: props.fullscreen ? t('widget.restore') : t('widget.fullscreen'),
          kbds: kbdsFor('toggle-widget-fullscreen'),
          onSelect: () => emit('toggleFullscreen')
        }]
      : [])
  ]
  if (windowItems.length) {
    groups.push({
      id: 'window',
      label: t('widget.headerMenu.window'),
      icon: 'i-lucide-app-window',
      submenu: true,
      items: windowItems
    })
  }

  if (shows('close') && (editable || (!!props.widgetLocked && !props.dashboardLocked))) {
    groups.push({
      id: 'close',
      items: [{
        id: 'close',
        icon: props.widgetLocked ? 'i-lucide-lock' : 'i-lucide-x',
        label: props.widgetLocked ? t('widget.unlockWidget') : t('widget.closeWidget'),
        kbds: props.widgetLocked ? kbdsFor('toggle-widget-lock') : kbdsFor('remove-widget'),
        danger: !props.widgetLocked,
        onSelect: () => props.widgetLocked ? emit('toggleLock') : emit('remove')
      }]
    })
  }

  return groups
})

const overflowEmpty = computed(() =>
  trailingEmpty.value || (!overflowGroups.value.length && !showOverflowCapture.value)
)

// Double-click the bar to maximize/restore — the window-title-bar convention,
// and the only place it fires. The body deliberately doesn't claim it: widgets
// generate their own UI and may need double-click themselves.
//
// The title's inline editor already stops its own dblclick, and the control
// buttons stop pointerdown but not dblclick, so guard against both rather than
// maximizing when someone double-taps the rerender button.
function onDblClick(e: MouseEvent) {
  const t = e.target
  if (t instanceof Element && t.closest('button, a, input, [contenteditable="true"]')) return
  emit('toggleMaximize')
}
</script>

<template>
  <div
    ref="headerEl"
    class="widget-hdr no-callout flex shrink-0 select-none items-center justify-between gap-1 overflow-hidden border-b bg-default/40 px-2 transition-all duration-300 ease-in-out"
    :class="[
      headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-7 border-default/70 opacity-100',
      // `touch-none` claims the touch so the drag isn't stolen by a scroll — but
      // only when there IS a drag. On a locked (or maximized) box nothing can
      // move, so the header stays a normal surface a finger can scroll the phone
      // stack from, which on a locked screen is otherwise all iframe.
      isLocked || maximized || fullscreen ? 'cursor-default' : 'touch-none cursor-grab active:cursor-grabbing'
    ]"
    @pointerdown="emit('pointerdown', $event)"
    @pointerenter="arm"
    @focusin="arm"
    @dblclick="onDblClick"
  >
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      <!-- Leading badge cluster. `contents` rather than a box: these stay direct
           flex items of the bar (an empty wrapper would still claim the parent's
           gap and push the title over), while the element itself is real enough
           to catch the right-click that opens the chrome menu. -->
      <div class="contents" @contextmenu.capture.prevent.stop="onChromeContextMenu">
        <!-- Embedded website: the site's own favicon before the title, matching
             how connection logos already lead a data widget's name. -->
        <!-- The widget's own icon (picked by its first build, editable here). -->
        <WidgetsWidgetIcon v-if="shows('widgetIcon')" :widget-id="widgetId" size="md" :editable="!isLocked" />
        <WidgetsEmbedSiteIcon v-if="shows('siteIcon')" :widget-id="widgetId" size="md" />
        <!-- Data connections this widget uses, as logos before the title; hover one
             for its account / status detail (standard connections + custom fetch). -->
        <WidgetsConnectionsIcons v-if="shows('connections')" :widgets="[{ id: widgetId, title }]" />
        <WidgetsPublicBadge v-if="shows('publicBadge')" :widgets="[{ id: widgetId, title }]" />
        <WidgetsPublishLinks v-if="shows('publishLinks')" :widgets="[{ id: widgetId, title }]" />
        <WidgetsUsageBadge v-if="shows('usageBadge')" :widgets="[{ id: widgetId, title }]" />
      </div>
      <UiEditableLabel
        ref="titleLabel"
        class="min-w-0 flex-1"
        :model-value="title"
        :editable="!isLocked"
        label-class="block min-w-0 truncate text-xs font-medium text-highlighted"
        input-class="w-full bg-transparent text-xs font-medium text-highlighted outline-none"
        @update:model-value="emit('rename', $event)"
      />
    </div>

    <!-- Trailing controls. The off-screen wire pill leads them and stays
         visible at rest (it's a status mark, not chrome). Hover actions are
         `display: none` until needed — max-width: 0 still left them in the
         parent's min-content, which is what kept "M.." in an empty bar.
         Right-click anywhere in here opens the chrome menu; strip the cluster
         bare and the stub at the end of it keeps that target alive. -->
    <div class="flex min-w-0 items-center gap-1" @contextmenu.capture.prevent.stop="onChromeContextMenu">
      <UPopover
        v-if="offScreenLinks?.length && shows('offScreenLinks')"
        v-model:open="offScreenMenuOpen"
      >
        <UTooltip :text="t('links.linkedElsewhere')">
          <button
            type="button"
            class="off-screen-link-badge flex items-center gap-0.5 rounded-full border border-primary/40 bg-default/90 px-1.5 py-0.5 text-[10px] font-medium text-primary shadow-sm"
            @pointerdown.stop
          >
            <UIcon name="i-lucide-corner-up-right" class="size-3" />
            <span v-if="offScreenLinks.length > 1">{{ offScreenLinks.length }}</span>
          </button>
        </UTooltip>
        <template #content>
          <div class="flex flex-col gap-0.5 p-1">
            <button
              v-for="entry in offScreenLinks"
              :key="entry.linkId"
              type="button"
              class="flex items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs hover:bg-elevated"
              @click="jumpToLink(entry)"
            >
              <UIcon name="i-lucide-link" class="size-3 shrink-0 text-dimmed" />
              <span class="truncate">{{ entry.otherTitle }}</span>
              <UIcon name="i-lucide-arrow-right" class="ml-auto size-3 shrink-0 text-dimmed" />
              <span class="text-dimmed">{{ t('links.jumpToScreen') }}</span>
            </button>
          </div>
        </template>
      </UPopover>

      <!-- Recording: the stop button lives OUTSIDE the hover cluster, so a take
           in progress is visible at rest. Safe to keep on screen because the
           recording crops to the body — this bar is not in the frame. It also
           ignores the `capture` preference: hiding the button mid-take would
           leave no way to stop it. -->
      <DashboardWidgetCaptureButton
        v-if="recordingHere"
        :widget-id="widgetId"
        :title="title"
        @screenshot="emit('screenshot')"
        @share-image="emit('shareImage')"
          @update-thumbnail="emit('updateThumbnail')"
      />

      <DashboardWidgetHeaderMenu
        v-if="!overflowEmpty"
        v-model:open="overflowOpen"
        class="header-actions-menu"
        :class="{ 'is-open': overflowOpen }"
        :groups="overflowGroups"
        :ariaLabel="t('widget.headerMenu.widgetAria')"
        :title="t('widget.headerMenu.title')"
      >
        <template v-if="showOverflowCapture" #capture>
          <DashboardWidgetCaptureButton
            :widget-id="widgetId"
            :title="title"
            variant="row"
            :disabled="isPrompt"
            @screenshot="emit('screenshot')"
            @share-image="emit('shareImage')"
          @update-thumbnail="emit('updateThumbnail')"
          />
        </template>
      </DashboardWidgetHeaderMenu>

      <div
        class="header-hover-actions hidden items-center gap-1 group-hover:flex focus-within:flex pointer-coarse:flex"
        :class="{ '!flex': captureOpen }"
      >
        <template v-if="actionsArmed">
        <!-- chat → capture → publish → re-boot → collapse / minimize / maximize /
             close. (The other editor tabs live in the hover footer.)

             `hidden` (not opacity / max-width) so the row is out of the flex
             min-content at rest and the title can use the bar. Shown on hover,
             keyboard focus, or a coarse/touch pointer. -->
        <UTooltip v-if="hasChat" :text="chat.label" :kbds="kbdsFor('toggle-edit')">
          <UButton
            :icon="chat.icon"
            :color="chatOpen ? 'primary' : 'neutral'"
            :variant="chatOpen ? 'soft' : 'ghost'"
            size="xs"
            square
            class="header-chat"
            :aria-label="chat.label"
            :aria-pressed="chatOpen"
            @pointerdown.stop
            @click="openChat"
          />
        </UTooltip>
        <DashboardWidgetCaptureButton
          v-if="!recordingHere && shows('capture')"
          v-model:open="captureOpen"
          :widget-id="widgetId"
          :title="title"
          :disabled="isPrompt"
          @screenshot="emit('screenshot')"
          @share-image="emit('shareImage')"
          @update-thumbnail="emit('updateThumbnail')"
        />
        <!-- The two publish doors: post it to the community for free, or sell it on
             the Marketplace. Each opens its own modal, straight away. -->
        <template v-if="shows('publish')">
          <UTooltip :text="t('widget.publishDoors.post')">
            <UButton
              :icon="COMMUNITY_ICON"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('widget.publishDoors.post')"
              @pointerdown.stop
              @click="emit('postCommunity')"
            />
          </UTooltip>
          <UTooltip :text="t('widget.publishDoors.sell')">
            <UButton
              icon="i-lucide-store"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('widget.publishDoors.sell')"
              @pointerdown.stop
              @click="emit('sell')"
            />
          </UTooltip>
        </template>
        <!-- Only on a widget that IS collapsed to its title: the way back out. Collapsing
             to the title is no longer offered from the chrome (the toggle-collapse
             shortcut remains); the View menu keeps "Collapse to tile". -->
        <UTooltip v-if="!isLocked && collapsed" :text="t('widget.expandTitle')">
          <UButton icon="i-lucide-panel-top" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.expandTitle')" @pointerdown.stop @click="emit('expandTitle')" />
        </UTooltip>
        <UTooltip v-if="shows('rerender')" :text="$t('widget.rerender')">
          <UButton
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :class="spinning ? 'widget-rerender-spin' : ''"
            :disabled="isPrompt"
            :aria-label="$t('widget.rerenderWidget')"
            @pointerdown.stop
            @click="onRerender"
          />
        </UTooltip>
        <UTooltip v-if="!isLocked && shows('tile')" :text="t('widget.collapseToTile')" :kbds="kbdsFor('toggle-tile')">
          <UButton
            icon="i-lucide-minimize"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.collapseToTile')"
            @pointerdown.stop
            @click="emit('collapseToTile')"
          />
        </UTooltip>
        <UTooltip v-if="!isLocked && shows('minimize')" :text="$t('widget.minimize')" :kbds="kbdsFor('minimize-widget')">
          <UButton
            icon="i-lucide-minimize-2"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :disabled="!maximized && !fullscreen && !!minimized"
            :aria-label="$t('widget.minimizeWidget')"
            @pointerdown.stop
            @click="emit('minimize')"
          />
        </UTooltip>
        <!-- Restore uses shrink — fullscreen-exit is not a Lucide icon and left an
             empty hole when the overlay is on. -->
        <UTooltip v-if="shows('maximize')" :text="maximized ? $t('widget.restore') : $t('widget.maximize')" :kbds="kbdsFor('toggle-maximize')">
          <UButton
            :icon="maximized ? 'i-lucide-shrink' : 'i-lucide-maximize-2'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="maximized ? $t('widget.restoreWidget') : $t('widget.maximizeWidget')"
            @pointerdown.stop
            @click="emit('toggleMaximize')"
          />
        </UTooltip>
        <UTooltip v-if="shows('fullscreen')" :text="fullscreen ? $t('widget.restore') : $t('widget.fullscreen')" :kbds="kbdsFor('toggle-widget-fullscreen')">
          <UButton
            :icon="fullscreen ? 'i-lucide-shrink' : 'i-lucide-maximize'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="fullscreen ? $t('widget.restoreWidget') : $t('widget.fullscreenWidget')"
            @pointerdown.stop
            @click="emit('toggleFullscreen')"
          />
        </UTooltip>
        <UTooltip
          v-if="shows('close') && (!isLocked || (widgetLocked && !dashboardLocked))"
          :text="widgetLocked ? $t('widget.unlockWidget') : $t('widget.closeWidget')"
          :kbds="widgetLocked ? kbdsFor('toggle-widget-lock') : kbdsFor('remove-widget')"
        >
          <UiLockCloseButton
            :locked="!!widgetLocked"
            :closable="!isLocked"
            :close-label="$t('widget.closeWidget')"
            :unlock-label="$t('widget.unlockWidget')"
            @close="emit('remove')"
            @unlock="emit('toggleLock')"
          />
        </UTooltip>
        </template>
      </div>

      <!-- Nothing left in the cluster: a faint stub that opens the chrome menu on
           either button, so the hidden controls can always be brought back. -->
      <UTooltip v-if="trailingEmpty" :text="t('widget.headerItems.empty')">
        <UButton
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="opacity-30 transition-opacity group-hover:opacity-100"
          :aria-label="t('widget.headerItems.empty')"
          @pointerdown.stop
          @click="onChromeContextMenu"
        />
      </UTooltip>
    </div>

    <!-- Header chrome show/hide menu (teleported to body, so the bar's
         overflow-hidden doesn't clip it). -->
    <UiContextMenu
      :open="chromeMenu.open"
      :x="chromeMenu.x"
      :y="chromeMenu.y"
      :items="headerItemGroups"
      :header="{ icon: 'i-lucide-panel-top', title: t('widget.headerItems.title'), description: t('widget.headerItems.description') }"
      @close="chromeMenu.close()"
    />
  </div>
</template>

<style scoped>
/* The bar is sized by the widget box the user dragged — collapse the icon
   cluster to a hamburger once those icons would eat the title. 28rem was set
   for the full hover row back when it also carried the editor tabs (~14 × 24px
   + gaps); without them it is ~8 icons, so 20rem leaves the title the same
   room. A phone or a narrow tile gets the menu, a wide box keeps one-tap icons. */
.widget-hdr {
  container: widget-hdr / inline-size;
}

.header-actions-menu {
  display: none;
}

.header-actions-menu.is-open {
  display: flex;
}

@container widget-hdr (max-width: 20rem) {
  .header-hover-actions {
    display: none !important;
  }

  .header-actions-menu {
    display: flex;
  }
}

/* One full turn on click — the visible receipt that the sandbox was re-booted. */
.widget-rerender-spin :deep(.iconify),
.widget-rerender-spin :deep(span[class*='i-lucide']) {
  animation: widget-rerender-spin 0.6s cubic-bezier(0.4, 0, 0.2, 1);
}

@keyframes widget-rerender-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .widget-rerender-spin :deep(.iconify),
  .widget-rerender-spin :deep(span[class*='i-lucide']) {
    animation: none;
  }
}
</style>
