<script setup lang="ts">
// The widget's drag-handle header bar: inline-editable title plus the hover
// controls (editor tabs, maximize, lock/remove). Collapses to zero height
// (rather than unmounting) so show/hide animates while the body grows to fill.
// Pure chrome — every action bubbles to WidgetBox, which owns the widget state.
//
// Which pieces the bar actually carries is a user setting (useWidgetHeaderItems),
// flipped from the two chrome clusters' own right-click menu — the same move as
// right-clicking the header's panel-button strip. The title between them keeps
// bubbling its right-click to WidgetBox, so the widget menu stays where it was.
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import { isRecordingWidget } from '~/composables/ui-chrome/useScreenRecorder'
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'
import {
  useWidgetEditorTab,
  WIDGET_EDITOR_TABS,
  WIDGET_EDITOR_TAB_META,
  type WidgetEditorTab
} from '~/composables/widgets/useWidgetEditorTab'
import { usePhoneWidgets } from '~/composables/phones/usePhoneWidgets'
import { useWidgetHeaderItems, useWidgetHeaderMenuItems } from '~/composables/widgets/useWidgetHeaderItems'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import type { WidgetHeaderMenuGroup } from '~/components/dashboard/DashboardWidgetHeaderMenu.vue'

const props = defineProps<{
  widgetId: string
  title: string
  headerHidden?: boolean
  isLocked: boolean
  maximized: boolean
  fullscreen?: boolean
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
  toggleMaximize: []
  toggleFullscreen: []
  rerender: []
  share: []
  sendPrivately: []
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
const { isVisible: shows } = useWidgetHeaderItems()

const { headerItemGroups } = useWidgetHeaderMenuItems()

// The chrome menu shares the app-wide overlay slot, so opening it closes the
// widget/canvas/tab menu and vice versa (see useOverlayContextMenu).
const chromeMenu = useScopedOverlayContextMenu(() => `widget-header:${props.widgetId}`)

function onChromeContextMenu(e: MouseEvent) {
  chromeMenu.show(e.clientX, e.clientY)
}

const view = useWidgetView()
const editorTabs = useWidgetEditorTab()
const activeEditorTab = computed(() => editorTabs.get(props.widgetId))

// App-only tabs (Backend / Data) exist only when this widget's active tree is an app —
// the shared map is written wherever the active version is read. A phone widget has no
// chat, code, wires or stats to open — its one editor is the phone's settings.
const appState = useWidgetAppState()
const isApp = computed(() => !!appState.value[props.widgetId]?.isApp)
const phoneWidgets = usePhoneWidgets()
const editorTabButtons = computed(() => {
  if (phoneWidgets.isPhoneWidget(props.widgetId)) {
    return [{ id: 'prompt' as WidgetEditorTab, icon: 'i-lucide-smartphone', labelKey: 'phones.editor.open' }]
  }
  return WIDGET_EDITOR_TABS
    .filter((id) => !WIDGET_EDITOR_TAB_META[id].appOnly || isApp.value)
    .map((id) => ({
      id,
      icon: WIDGET_EDITOR_TAB_META[id].icon,
      labelKey: WIDGET_EDITOR_TAB_META[id].labelKey
    }))
})

function openEditorTab(tab: WidgetEditorTab) {
  editorTabs.open(props.widgetId, tab)
}

function showWidget() {
  view.set(props.widgetId, 'ui')
}

function isEditorTabActive(tab: WidgetEditorTab) {
  return props.isPrompt && activeEditorTab.value === tab
}

/** A take pointed at this widget promotes its control out of the hover cluster. */
const recordingHere = computed(() => isRecordingWidget(props.widgetId))

// True when the trailing cluster would render nothing at all — every control
// hidden and no live status mark. A hidden button can't be right-clicked, so the
// bar then shows a faint stub instead: the same escape hatch the panel strip
// keeps when its own buttons have all been switched off.
const trailingEmpty = computed(() => {
  const editable = !props.isLocked
  return ![
    !!props.offScreenLinks?.length && shows('offScreenLinks'),
    recordingHere.value,
    editable && shows('editorTabs'),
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

  if (editable && shows('editorTabs')) {
    const items = [
      ...(props.isPrompt
        ? [{
            id: 'show',
            icon: 'i-lucide-layout-dashboard',
            label: t('widget.showWidget'),
            kbds: kbdsFor('toggle-edit'),
            onSelect: showWidget
          }]
        : []),
      ...editorTabButtons.value.map(tab => ({
        id: tab.id,
        icon: tab.icon,
        label: t(tab.labelKey),
        kbds: tab.id === 'prompt' && !props.isPrompt ? kbdsFor('toggle-edit') : undefined,
        active: isEditorTabActive(tab.id),
        onSelect: () => openEditorTab(tab.id)
      }))
    ]
    groups.push({
      id: 'editor',
      label: t('widget.headerMenu.editor'),
      icon: 'i-lucide-message-square',
      submenu: true,
      items
    })
  }

  const actions = [
    ...(shows('publish')
      ? [{
          id: 'publish',
          icon: 'i-lucide-share-2',
          label: t('widget.shareToCommunity'),
          onSelect: () => emit('share')
        }, {
          // Beside Publish: the other way a widget leaves the account, to one
          // person instead of everyone.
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
        <WidgetsEmbedSiteIcon v-if="shows('siteIcon')" :widget-id="widgetId" size="md" />
        <!-- Data connections this widget uses, as logos before the title; hover one
             for its account / status detail (standard connections + custom fetch). -->
        <WidgetsConnectionsIcons v-if="shows('connections')" :widgets="[{ id: widgetId, title }]" />
        <WidgetsPublicBadge v-if="shows('publicBadge')" :widgets="[{ id: widgetId, title }]" />
        <WidgetsAppBadge v-if="shows('publicBadge') && isApp" :widget-id="widgetId" />
        <WidgetsPublishLinks v-if="shows('publishLinks')" :widgets="[{ id: widgetId, title }]" />
        <WidgetsUsageBadge v-if="shows('usageBadge')" :widgets="[{ id: widgetId, title }]" />
      </div>
      <UiEditableLabel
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
      />

      <DashboardWidgetHeaderMenu
        v-if="!overflowEmpty"
        v-model:open="overflowOpen"
        class="header-actions-menu"
        :class="{ 'is-open': overflowOpen }"
        :groups="overflowGroups"
        :ariaLabel="t('widget.headerMenu.widgetAria')"
        :title="t('widget.headerMenu.title')"
        :active="isPrompt"
      >
        <template v-if="showOverflowCapture" #capture>
          <DashboardWidgetCaptureButton
            :widget-id="widgetId"
            :title="title"
            variant="row"
            :disabled="isPrompt"
            @screenshot="emit('screenshot')"
            @share-image="emit('shareImage')"
          />
        </template>
      </DashboardWidgetHeaderMenu>

      <div
        class="header-hover-actions hidden items-center gap-1 group-hover:flex focus-within:flex pointer-coarse:flex"
      >
        <template v-if="actionsArmed">
        <!-- Editor tabs first (Chat / Wires / Code / Terminal), then capture →
             publish → re-boot → collapse / minimize / maximize / close.

             `hidden` (not opacity / max-width) so the row is out of the flex
             min-content at rest and the title can use the bar. Shown on hover,
             keyboard focus, or a coarse/touch pointer. -->
        <template v-if="!isLocked && shows('editorTabs')">
          <UTooltip
            v-if="isPrompt"
            :text="$t('widget.showWidget')"
            :kbds="kbdsFor('toggle-edit')"
          >
            <UButton
              icon="i-lucide-layout-dashboard"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('widget.showWidget')"
              @pointerdown.stop
              @click="showWidget"
            />
          </UTooltip>
          <UTooltip
            v-for="tabBtn in editorTabButtons"
            :key="tabBtn.id"
            :text="$t(tabBtn.labelKey)"
            :kbds="tabBtn.id === 'prompt' && !isPrompt ? kbdsFor('toggle-edit') : undefined"
          >
            <UButton
              :icon="tabBtn.icon"
              :color="isEditorTabActive(tabBtn.id) ? 'primary' : 'neutral'"
              :variant="isEditorTabActive(tabBtn.id) ? 'soft' : 'ghost'"
              size="xs"
              square
              :aria-label="$t(tabBtn.labelKey)"
              @pointerdown.stop
              @click="openEditorTab(tabBtn.id)"
            />
          </UTooltip>
        </template>
        <DashboardWidgetCaptureButton
          v-if="!recordingHere && shows('capture')"
          :widget-id="widgetId"
          :title="title"
          :disabled="isPrompt"
          @screenshot="emit('screenshot')"
          @share-image="emit('shareImage')"
        />
        <UTooltip v-if="shows('publish')" :text="$t('widget.shareToCommunity')">
          <UButton
            icon="i-lucide-share-2"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('widget.shareToCommunity')"
            @pointerdown.stop
            @click="emit('share')"
          />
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
        <!-- Park it as an app-icon tile. Distinct from minimize, which just makes
             the box smaller — this unmounts the widget until you click it open. -->
        <UTooltip v-if="!isLocked && shows('tile')" :text="$t('widget.collapseToTile')" :kbds="kbdsFor('toggle-tile')">
          <UButton
            icon="i-lucide-minimize"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('widget.collapseToTile')"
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
   cluster to a hamburger once those icons would eat the title. 28rem is just
   above the full hover row (~14 × 24px + gaps), so a phone or a narrow tile
   gets the menu and a wide box keeps one-tap icons. */
.widget-hdr {
  container: widget-hdr / inline-size;
}

.header-actions-menu {
  display: none;
}

.header-actions-menu.is-open {
  display: flex;
}

@container widget-hdr (max-width: 28rem) {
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
