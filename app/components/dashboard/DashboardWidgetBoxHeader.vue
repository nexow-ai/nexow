<script setup lang="ts">
// The widget's drag-handle header bar: inline-editable title plus the hover
// controls (edit/show toggle, maximize, lock/remove). Collapses to zero height
// (rather than unmounting) so show/hide animates while the body grows to fill.
// Pure chrome — every action bubbles to WidgetBox, which owns the widget state.
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'

defineProps<{
  widgetId: string
  title: string
  headerHidden?: boolean
  isLocked: boolean
  maximized: boolean
  minimized?: boolean
  isPrompt: boolean
  widgetLocked?: boolean
  dashboardLocked?: boolean
}>()

const emit = defineEmits<{
  pointerdown: [e: PointerEvent]
  rename: [title: string]
  toggleView: []
  minimize: []
  collapseToTile: []
  toggleMaximize: []
  rerender: []
  share: []
  remove: []
  toggleLock: []
}>()

const { kbdsFor } = useShortcutConfig()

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
})
</script>

<template>
  <div
    class="no-callout flex shrink-0 select-none items-center justify-between gap-1 overflow-hidden border-b bg-default/40 px-2 transition-all duration-300 ease-in-out"
    :class="[
      headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-7 border-default/70 opacity-100',
      // `touch-none` claims the touch so the drag isn't stolen by a scroll — but
      // only when there IS a drag. On a locked (or maximized) box nothing can
      // move, so the header stays a normal surface a finger can scroll the phone
      // stack from, which on a locked screen is otherwise all iframe.
      isLocked || maximized ? 'cursor-default' : 'touch-none cursor-grab active:cursor-grabbing'
    ]"
    @pointerdown="emit('pointerdown', $event)"
    @dblclick="onDblClick"
  >
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      <!-- Embedded website: the site's own favicon before the title, matching
           how connection logos already lead a data widget's name. -->
      <WidgetsEmbedSiteIcon :widget-id="widgetId" size="md" />
      <!-- Data connections this widget uses, as logos before the title; hover one
           for its account / status detail (standard connections + custom fetch). -->
      <WidgetsConnectionsIcons :widgets="[{ id: widgetId, title }]" />
      <WidgetsPublicBadge :widgets="[{ id: widgetId, title }]" />
      <WidgetsUsageBadge :widgets="[{ id: widgetId, title }]" />
      <UiEditableLabel
        :model-value="title"
        :editable="!isLocked"
        label-class="truncate text-xs font-medium text-highlighted"
        input-class="w-full bg-transparent text-xs font-medium text-highlighted outline-none"
        @update:model-value="emit('rename', $event)"
      />
    </div>

    <!-- Controls fade in only while the widget is hovered, keeping the header
         clean at rest. -->
    <div class="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
      <!-- Re-boot the widget's sandbox with the same code: the fix for a stalled
           stream or a render that threw, without touching the prompt. -->
      <UTooltip :text="$t('widget.rerender')">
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
      <UTooltip :text="$t('widget.shareToCommunity')">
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
      <UTooltip v-if="!isLocked" :text="isPrompt ? $t('widget.showWidget') : $t('widget.editPrompt')" :kbds="kbdsFor('toggle-edit')">
        <UButton
          :icon="isPrompt ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="isPrompt ? $t('widget.showWidget') : $t('widget.editWidgetPrompt')"
          @pointerdown.stop
          @click="emit('toggleView')"
        />
      </UTooltip>
      <!-- Park it as an app-icon tile. Distinct from minimize, which just makes
           the box smaller — this unmounts the widget until you click it open. -->
      <UTooltip v-if="!isLocked" :text="$t('widget.collapseToTile')">
        <UButton
          icon="i-lucide-panels-top-left"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('widget.collapseToTile')"
          @pointerdown.stop
          @click="emit('collapseToTile')"
        />
      </UTooltip>
      <UTooltip v-if="!isLocked" :text="$t('widget.minimize')">
        <UButton
          icon="i-lucide-minimize-2"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="!maximized && !!minimized"
          :aria-label="$t('widget.minimizeWidget')"
          @pointerdown.stop
          @click="emit('minimize')"
        />
      </UTooltip>
      <!-- Restore uses lucide-minimize (corner brackets). fullscreen-exit is not
           a Lucide icon — it rendered as an empty button and left a hole when
           maximized. -->
      <UTooltip :text="maximized ? $t('widget.restore') : $t('widget.maximize')" :kbds="kbdsFor('toggle-maximize')">
        <UButton
          :icon="maximized ? 'i-lucide-minimize' : 'i-lucide-maximize-2'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="maximized ? $t('widget.restoreWidget') : $t('widget.maximizeWidget')"
          @pointerdown.stop
          @click="emit('toggleMaximize')"
        />
      </UTooltip>
      <UTooltip
        v-if="!isLocked || (widgetLocked && !dashboardLocked)"
        :text="widgetLocked ? $t('widget.unlockWidget') : $t('widget.removeWidget')"
        :kbds="widgetLocked ? undefined : kbdsFor('remove-widget')"
      >
        <UiLockCloseButton
          :locked="!!widgetLocked"
          :closable="!isLocked"
          :close-label="$t('widget.removeWidget')"
          :unlock-label="$t('widget.unlockWidget')"
          @close="emit('remove')"
          @unlock="emit('toggleLock')"
        />
      </UTooltip>
    </div>
  </div>
</template>

<style scoped>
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
