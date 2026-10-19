<script setup lang="ts">
// The group container's drag-handle header. In a tabs Join the header IS the
// editable widget tab strip (click to switch, double-click to rename); a frozen
// Group or mosaic shows one named header. Plus the fan-out controls (layout
// toggle, editor tabs, maximize, lock/remove). Pure chrome — every action
// bubbles to GroupBox, which owns the group state.
import type { Group, Widget } from '~/composables/widgets/useDashboards'
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import {
  WIDGET_EDITOR_TABS,
  WIDGET_EDITOR_TAB_META,
  type WidgetEditorTab
} from '~/composables/widgets/useWidgetEditorTab'
import type { WidgetHeaderMenuGroup } from '~/components/dashboard/DashboardWidgetHeaderMenu.vue'

const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

const props = defineProps<{
  group: Group
  members: Widget[]
  activeMemberId?: string
  isLocked: boolean
  maximized: boolean
  fullscreen?: boolean
  minimized?: boolean
  isJoin: boolean
  allPrompt: boolean
  /** Shared editor tab when every member is open on the same one; null otherwise. */
  allEditorTab: WidgetEditorTab | null
  dashboardLocked?: boolean
}>()

const overflowOpen = ref(false)

const emit = defineEmits<{
  pointerdown: [e: PointerEvent]
  settled: []
  renameGroup: [title: string]
  renameMember: [payload: { id: string, title: string }]
  setActiveTab: [id: string]
  setLayout: [layout: 'tabs' | 'mosaic']
  openEditorTab: [tab: WidgetEditorTab]
  showAllWidgets: []
  minimize: []
  toggleMaximize: []
  toggleFullscreen: []
  rerender: []
  remove: []
  toggleLock: []
}>()

// A group fans one tab out to every member; the app-only tabs (Backend / Data) are
// per-widget surfaces and stay out of the group cluster.
const editorTabButtons = WIDGET_EDITOR_TABS.filter((id) => !WIDGET_EDITOR_TAB_META[id].appOnly).map((id) => ({
  id,
  icon: WIDGET_EDITOR_TAB_META[id].icon,
  labelKey: WIDGET_EDITOR_TAB_META[id].labelKey
}))

// Mirrors the free widget header: one turn of the icon as the receipt that every
// member's sandbox was re-booted.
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
})

const overflowGroups = computed<WidgetHeaderMenuGroup[]>(() => {
  const editable = !props.isLocked
  const groups: WidgetHeaderMenuGroup[] = []

  if (editable) {
    const items = [
      ...(props.allPrompt
        ? [{
            id: 'show',
            icon: 'i-lucide-layout-dashboard',
            label: t('widget.showWidgets'),
            onSelect: () => emit('showAllWidgets')
          }]
        : []),
      ...editorTabButtons.map(tab => ({
        id: tab.id,
        icon: tab.icon,
        label: t(tab.labelKey),
        active: props.allEditorTab === tab.id,
        onSelect: () => emit('openEditorTab', tab.id)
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
    {
      id: 'rerender',
      icon: 'i-lucide-refresh-cw',
      label: t('widget.rerenderGroup'),
      spinning: spinning.value,
      disabled: props.allPrompt,
      onSelect: onRerender
    },
    ...(editable && props.isJoin
      ? [{
          id: 'layout',
          icon: 'i-lucide-layout-grid',
          label: props.group.layout === 'mosaic' ? t('widget.switchToTabs') : t('widget.mosaic'),
          active: props.group.layout === 'mosaic',
          onSelect: () => emit('setLayout', props.group.layout === 'mosaic' ? 'tabs' : 'mosaic')
        }]
      : [])
  ]
  groups.push({ id: 'actions', items: actions })

  const windowItems = [
    ...(editable
      ? [{
          id: 'minimize',
          icon: 'i-lucide-minimize-2',
          label: t('widget.minimize'),
          kbds: kbdsFor('minimize-widget'),
          disabled: !props.maximized && !props.fullscreen && !!props.minimized,
          onSelect: () => emit('minimize')
        }]
      : []),
    {
      id: 'maximize',
      icon: props.maximized ? 'i-lucide-shrink' : 'i-lucide-maximize-2',
      label: props.maximized ? t('widget.restore') : t('widget.maximize'),
      kbds: kbdsFor('toggle-maximize'),
      onSelect: () => emit('toggleMaximize')
    },
    {
      id: 'fullscreen',
      icon: props.fullscreen ? 'i-lucide-shrink' : 'i-lucide-maximize',
      label: props.fullscreen ? t('widget.restore') : t('widget.fullscreen'),
      kbds: kbdsFor('toggle-widget-fullscreen'),
      onSelect: () => emit('toggleFullscreen')
    }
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

  if (editable || (props.group.locked && !props.dashboardLocked)) {
    groups.push({
      id: 'close',
      items: [{
        id: 'close',
        icon: props.group.locked ? 'i-lucide-lock' : 'i-lucide-x',
        label: props.group.locked ? t('widget.unlockGroup') : t('widget.removeGroup'),
        danger: !props.group.locked,
        onSelect: () => props.group.locked ? emit('toggleLock') : emit('remove')
      }]
    })
  }

  return groups
})
</script>

<template>
  <div
    class="widget-hdr no-callout flex shrink-0 select-none items-center justify-between gap-1 overflow-hidden border-b bg-default/60 px-2 transition-all duration-300 ease-in-out"
    :class="[
      group.headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-7 border-default/70 opacity-100',
      // Only claim the touch when the box can actually be dragged — see the same
      // note in DashboardWidgetBoxHeader.
      isLocked || maximized || fullscreen ? 'cursor-default' : 'touch-none cursor-grab active:cursor-grabbing'
    ]"
    @pointerdown="emit('pointerdown', $event)"
    @transitionend.self="emit('settled')"
  >
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      <!-- Data connections across the group's members, as logos before the title;
           hover one for its account / status detail. -->
      <WidgetsConnectionsIcons :widgets="members.map((m) => ({ id: m.id, title: m.title }))" />
      <WidgetsPublicBadge :widgets="members.map((m) => ({ id: m.id, title: m.title }))" />
      <WidgetsPublishLinks :widgets="members.map((m) => ({ id: m.id, title: m.title }))" />
      <WidgetsUsageBadge :widgets="members.map((m) => ({ id: m.id, title: m.title }))" />

      <!-- Tabs Join: the header IS the editable widget tabs (click to switch,
           double-click to rename). Group / mosaic: one named header. -->
      <div v-if="group.layout !== 'tabs'" class="flex min-w-0 items-center gap-1.5">
        <UIcon name="i-lucide-group" class="size-3.5 shrink-0 text-muted" />
        <UiEditableLabel
          :model-value="group.title"
          :editable="!isLocked"
          @update:model-value="emit('renameGroup', $event)"
        />
      </div>
      <div v-else class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        <div
          v-for="m in members"
          :key="m.id"
          class="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium transition-colors"
          :class="m.id === activeMemberId ? 'bg-primary/15 text-primary' : 'text-muted hover:bg-default/60 hover:text-highlighted'"
          @pointerdown.stop
          @click="emit('setActiveTab', m.id)"
        >
          <UiEditableLabel
            :model-value="m.title"
            :editable="!isLocked"
            @update:model-value="emit('renameMember', { id: m.id, title: $event })"
          />
        </div>
      </div>
    </div>

    <DashboardWidgetHeaderMenu
      v-model:open="overflowOpen"
      class="header-actions-menu"
      :class="{ 'is-open': overflowOpen }"
      :groups="overflowGroups"
      :ariaLabel="t('widget.headerMenu.groupAria')"
      :title="t('widget.headerMenu.title')"
      :active="allPrompt"
    />

    <div
      class="header-hover-actions hidden items-center gap-1 group-hover/box:flex focus-within:flex pointer-coarse:flex"
    >
      <template v-if="!isLocked">
        <UTooltip v-if="allPrompt" :text="$t('widget.showWidgets')">
          <UButton
            icon="i-lucide-layout-dashboard"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('widget.showAllWidgets')"
            @pointerdown.stop
            @click="emit('showAllWidgets')"
          />
        </UTooltip>
        <UTooltip
          v-for="tabBtn in editorTabButtons"
          :key="tabBtn.id"
          :text="$t(tabBtn.labelKey)"
        >
          <UButton
            :icon="tabBtn.icon"
            :color="allEditorTab === tabBtn.id ? 'primary' : 'neutral'"
            :variant="allEditorTab === tabBtn.id ? 'soft' : 'ghost'"
            size="xs"
            square
            :aria-label="$t(tabBtn.labelKey)"
            @pointerdown.stop
            @click="emit('openEditorTab', tabBtn.id)"
          />
        </UTooltip>
      </template>
      <!-- Re-boot every member's sandbox with its current code. -->
      <UTooltip :text="$t('widget.rerenderGroup')">
        <UButton
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :class="spinning ? 'group-rerender-spin' : ''"
          :disabled="allPrompt"
          :aria-label="$t('widget.rerenderGroup')"
          @pointerdown.stop
          @click="onRerender"
        />
      </UTooltip>
      <UTooltip v-if="!isLocked && isJoin" :text="group.layout === 'mosaic' ? $t('widget.switchToTabs') : $t('widget.mosaic')">
        <UButton
          icon="i-lucide-layout-grid"
          :color="group.layout === 'mosaic' ? 'primary' : 'neutral'"
          :variant="group.layout === 'mosaic' ? 'soft' : 'ghost'"
          size="xs"
          square
          :aria-label="group.layout === 'mosaic' ? $t('widget.switchToTabsLayout') : $t('widget.switchToMosaicLayout')"
          @pointerdown.stop
          @click="emit('setLayout', group.layout === 'mosaic' ? 'tabs' : 'mosaic')"
        />
      </UTooltip>
      <UTooltip v-if="!isLocked" :text="$t('widget.minimize')" :kbds="kbdsFor('minimize-widget')">
        <UButton
          icon="i-lucide-minimize-2"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="!maximized && !fullscreen && !!minimized"
          :aria-label="$t('widget.minimizeGroup')"
          @pointerdown.stop
          @click="emit('minimize')"
        />
      </UTooltip>
      <UTooltip :text="maximized ? $t('widget.restore') : $t('widget.maximize')" :kbds="kbdsFor('toggle-maximize')">
        <UButton
          :icon="maximized ? 'i-lucide-shrink' : 'i-lucide-maximize-2'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="maximized ? $t('widget.restoreGroup') : $t('widget.maximizeGroup')"
          @pointerdown.stop
          @click="emit('toggleMaximize')"
        />
      </UTooltip>
      <UTooltip :text="fullscreen ? $t('widget.restore') : $t('widget.fullscreen')" :kbds="kbdsFor('toggle-widget-fullscreen')">
        <UButton
          :icon="fullscreen ? 'i-lucide-shrink' : 'i-lucide-maximize'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="fullscreen ? $t('widget.restoreGroup') : $t('widget.fullscreenGroup')"
          @pointerdown.stop
          @click="emit('toggleFullscreen')"
        />
      </UTooltip>
      <UTooltip v-if="!isLocked || (group.locked && !dashboardLocked)" :text="group.locked ? $t('widget.unlockGroup') : $t('widget.removeGroup')">
        <UiLockCloseButton
          :locked="!!group.locked"
          :closable="!isLocked"
          :close-label="$t('widget.removeGroup')"
          :unlock-label="$t('widget.unlockGroup')"
          @close="emit('remove')"
          @unlock="emit('toggleLock')"
        />
      </UTooltip>
    </div>
  </div>
</template>

<style scoped>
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

.group-rerender-spin :deep(.iconify),
.group-rerender-spin :deep(span[class*='i-lucide']) {
  animation: group-rerender-spin 0.6s cubic-bezier(0.4, 0, 0.2, 1);
}

@keyframes group-rerender-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .group-rerender-spin :deep(.iconify),
  .group-rerender-spin :deep(span[class*='i-lucide']) {
    animation: none;
  }
}
</style>
