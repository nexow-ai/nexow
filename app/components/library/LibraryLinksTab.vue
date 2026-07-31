<script setup lang="ts">
// The Links tab of the widgets panel: every inter-widget Link, with a
// source → target subtitle and enable/disable + delete actions.
const { dashboards, activeDashboard, addWidget } = useDashboards()
const { links, rename: renameLink, remove: removeLink, toggle: toggleLink } = useLinks()
const { layout, gridClass } = useLibraryLayout()

// Title lookup for the source ↔ target subtitle.
const widgetTitleById = computed(() => {
  const m = new Map<string, string>()
  for (const d of dashboards.value) for (const w of d.widgets) m.set(w.id, w.title)
  return m
})
function linkSubtitle(l: { sourceWidgetId: string, targetWidgetId: string, bidirectional: boolean }): string {
  const s = widgetTitleById.value.get(l.sourceWidgetId) ?? '—'
  const t = widgetTitleById.value.get(l.targetWidgetId) ?? '—'
  return `${s} ${l.bidirectional ? '↔' : '→'} ${t}`
}

function createWidget() {
  addWidget(activeDashboard.value?.id)
}
</script>

<template>
  <LibraryWelcomePanel
    v-if="!links.length"
    icon="i-lucide-link"
    title-key="library.welcome.links.title"
    body-key="library.welcome.links.body"
    action-label-key="library.welcome.links.action"
    hint-key="library.welcome.links.hint"
    @action="createWidget"
  />
  <template v-else>
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('library.linksCount', { count: links.length }) }}</div>
    <div :class="gridClass">
      <LibraryRow
        v-for="l in links"
        :key="l.id"
        :draggable="false"
        :layout="layout"
        icon="i-lucide-link"
        :title="l.title"
        :subtitle="linkSubtitle(l)"
        @rename="renameLink(l.id, $event)"
      >
        <template #actions>
          <UButton
            :icon="l.enabled ? 'i-lucide-zap' : 'i-lucide-zap-off'"
            :color="l.enabled ? 'primary' : 'neutral'"
            variant="ghost"
            size="xs"
            square
            :aria-label="l.enabled ? $t('library.disableLink') : $t('library.enableLink')"
            @click="toggleLink(l.id, !l.enabled)"
          />
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            square
            class="opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100"
            :aria-label="$t('library.deleteLink')"
            @click="removeLink(l.id)"
          />
        </template>
      </LibraryRow>
    </div>
  </template>
</template>
