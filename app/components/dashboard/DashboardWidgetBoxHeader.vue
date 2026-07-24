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
  toggleMaximize: []
  share: []
  remove: []
  toggleLock: []
}>()

const { kbdsFor } = useShortcutConfig()
</script>

<template>
  <div
    class="flex shrink-0 touch-none select-none items-center justify-between gap-1 overflow-hidden border-b bg-default/40 px-2 transition-all duration-300 ease-in-out"
    :class="[
      headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-7 border-default/70 opacity-100',
      isLocked || maximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
    ]"
    @pointerdown="emit('pointerdown', $event)"
  >
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      <!-- Data connections this widget uses, as logos before the title; hover one
           for its account / status detail (standard connections + custom fetch). -->
      <WidgetsConnectionsIcons :widgets="[{ id: widgetId, title }]" />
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
      <UTooltip :text="$t('widget.shareToMarketplace')">
        <UButton
          icon="i-lucide-store"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('widget.shareToMarketplace')"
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
      <UTooltip :text="maximized ? $t('widget.restore') : $t('widget.maximize')" :kbds="kbdsFor('toggle-maximize')">
        <UButton
          :icon="maximized ? 'i-lucide-fullscreen-exit' : 'i-lucide-maximize-2'"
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
