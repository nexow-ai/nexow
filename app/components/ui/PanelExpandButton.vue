<script setup lang="ts">
// The maximize / restore control every panel title bar carries, immediately left
// of its close button. Toggling it only moves the panel's own column into a
// fixed-position sheet (see usePanelExpand + `.chrome-panel-expanded`), so the
// panel is never remounted and nothing inside it is lost. Double-clicking the
// title bar presses it (PanelStack), and so does Shift+X.
const props = defineProps<{ panelId: string }>()

const { isPanelExpanded, togglePanelExpanded } = usePanelExpand()
const { t } = useI18n({ useScope: 'global' })

const expanded = computed(() => isPanelExpanded(props.panelId))
const label = computed(() => expanded.value ? t('common.collapsePanel') : t('common.expandPanel'))
</script>

<template>
  <UTooltip :text="label">
    <UButton
      :icon="expanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :aria-label="label"
      data-panel-expand
      @click="togglePanelExpanded(panelId)"
    />
  </UTooltip>
</template>
