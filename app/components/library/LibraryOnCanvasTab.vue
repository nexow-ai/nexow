<script setup lang="ts">
// The On canvas tab of the widgets panel: every open widget grouped by title.
// Reads the shared stores directly; the parent only loads them when the panel opens.
const {
  activeId,
  activeDashboard,
  addWidget,
  updateWidget,
  highlightWidgetId,
  focusWidget,
  dashboards
} = useDashboards()
const { startDrag, endLibraryDrag } = useWidgetDnD()
const { thumbnailFor, isFresh } = useWidgetThumbnails()

interface WidgetInstance {
  dashboardId: string
  dashboardName: string
  widgetId: string
}
interface WidgetGroup {
  title: string
  instances: WidgetInstance[]
}

// Group every on-canvas widget by title so a widget that lives on more than one
// screen shows as a single row whose subtitle lists all the screens it's on.
// Grouped widgets are excluded — they show under the Groups tab via their group.
const openGroups = computed<WidgetGroup[]>(() => {
  const groups = new Map<string, WidgetGroup>()
  for (const d of dashboards.value) {
    for (const w of d.widgets) {
      if (w.groupId) continue
      let g = groups.get(w.title)
      if (!g) {
        g = { title: w.title, instances: [] }
        groups.set(w.title, g)
      }
      g.instances.push({ dashboardId: d.id, dashboardName: d.name, widgetId: w.id })
    }
  }
  return [...groups.values()]
})

/** Distinct screen names a widget group spans, for the row subtitle. */
function groupScreens(g: WidgetGroup): string {
  return [...new Set(g.instances.map((i) => i.dashboardName))].join(', ')
}

/** The rendered preview for a grouped widget: the first instance that has one. */
function groupThumbnail(g: WidgetGroup): string | undefined {
  for (const i of g.instances) {
    const t = thumbnailFor(i.widgetId)
    if (t) return t
  }
  return undefined
}

/** True while any instance of the group just had its preview (re)captured. */
function groupFresh(g: WidgetGroup): boolean {
  return g.instances.some((i) => isFresh(i.widgetId))
}

/** Cycle the locate target to the next screen the widget is on. */
function locateGroup(g: WidgetGroup) {
  const current = g.instances.findIndex((i) => i.dashboardId === activeId.value)
  const next = g.instances[(current + 1) % g.instances.length]
  if (next) focusWidget(next.dashboardId, next.widgetId)
}

/** Renaming a grouped widget renames every copy so they stay grouped. */
function renameGroup(g: WidgetGroup, title: string) {
  for (const i of g.instances) updateWidget(i.dashboardId, i.widgetId, { title })
}

/** Highlight the copy on the active screen if present, else the first one. */
function highlightGroup(g: WidgetGroup) {
  const onActive = g.instances.find((i) => i.dashboardId === activeId.value)
  highlightWidgetId.value = (onActive ?? g.instances[0])?.widgetId ?? null
}

function createWidget() {
  addWidget(activeDashboard.value?.id)
}
</script>

<template>
  <LibraryWelcomePanel
    v-if="!openGroups.length"
    icon="i-lucide-crosshair"
    title-key="library.welcome.onCanvas.title"
    body-key="library.welcome.onCanvas.body"
    action-label-key="library.welcome.onCanvas.action"
    hint-key="library.welcome.onCanvas.hint"
    @action="createWidget"
  />
  <div v-else class="flex flex-col gap-1 pt-1">
    <LibraryRow
      v-for="g in openGroups"
      :key="g.title"
      :title="g.title"
      :subtitle="groupScreens(g)"
      preview
      :thumbnail="groupThumbnail(g)"
      :fresh="groupFresh(g)"
      @rename="renameGroup(g, $event)"
      @dragstart="startDrag($event, 'open', g.instances[0]!.widgetId, g.title)"
      @dragend="endLibraryDrag"
      @mouseenter="highlightGroup(g)"
      @mouseleave="highlightWidgetId = null"
    >
      <template #actions>
        <UButton
          :icon="g.instances.length > 1 ? 'i-lucide-locate-fixed' : 'i-lucide-crosshair'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          :aria-label="g.instances.length > 1 ? $t('library.cycleScreens') : $t('library.locateWidget')"
          @click="locateGroup(g)"
        />
      </template>
    </LibraryRow>
  </div>
</template>
