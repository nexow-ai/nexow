<script setup lang="ts">
// The maximize / restore control every panel title bar carries, immediately left
// of its close button. Toggling it only moves the panel's own column into a
// fixed-position sheet (see usePanelExpand + `.chrome-panel-expanded`), so the
// panel is never remounted and nothing inside it is lost.
//
// Beside it, the way from the side panel to the panel's full page in the app shell
// (/copilot, /settings…), when the panel has one. As a page, neither shows: a page
// is already as large as it gets.
import { panelPagePath } from '~/composables/ui-chrome/panelPages'

const props = defineProps<{ panelId: string }>()

const { isPanelExpanded, togglePanelExpanded } = usePanelExpand()
const { t } = useI18n({ useScope: 'global' })
const panelPage = usePanelPage()

const expanded = computed(() => isPanelExpanded(props.panelId))
const label = computed(() => expanded.value ? t('common.collapsePanel') : t('common.expandPanel'))
const pagePath = computed(() => panelPagePath(props.panelId))
</script>

<template>
  <template v-if="!panelPage.page">
    <UTooltip v-if="pagePath" :text="t('common.openAsPage')">
      <UButton
        :to="pagePath"
        icon="i-lucide-app-window"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('common.openAsPage')"
        data-panel-open-page
      />
    </UTooltip>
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
</template>
