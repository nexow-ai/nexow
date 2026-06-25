<script setup lang="ts">
import type { GroupLibraryEntry, LibraryEntry } from '~/utils/widgetDb'

const {
  dashboards,
  activeId,
  deployFromLibrary,
  deployGroup,
  updateWidget,
  updateGroup,
  highlightWidgetId,
  focusWidget,
  setActive
} = useDashboards()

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

// ---- Groups currently on the canvas ----
interface GroupInstance {
  dashboardId: string
  dashboardName: string
  groupId: string
  title: string
  memberCount: number
}
const canvasGroups = computed<GroupInstance[]>(() =>
  dashboards.value.flatMap((d) =>
    (d.groups ?? []).map((g) => ({
      dashboardId: d.id,
      dashboardName: d.name,
      groupId: g.id,
      title: g.title,
      memberCount: g.memberIds.length
    }))
  )
)

// ---- Links: title lookup for the source ↔ target subtitle ----
const widgetTitleById = computed(() => {
  const m = new Map<string, string>()
  for (const d of dashboards.value) for (const w of d.widgets) m.set(w.id, w.title)
  return m
})
function linkSubtitle(l: { sourceWidgetId: string; targetWidgetId: string; bidirectional: boolean }): string {
  const s = widgetTitleById.value.get(l.sourceWidgetId) ?? '—'
  const t = widgetTitleById.value.get(l.targetWidgetId) ?? '—'
  return `${s} ${l.bidirectional ? '↔' : '→'} ${t}`
}

const { library, libraryOpen, loadLibrary, renameLibrary, removeFromLibrary } = useWidgetLibrary()
const { groupLibrary, loadGroupLibrary, renameGroupLibrary, removeFromGroupLibrary } = useGroupLibrary()
const { links, load: loadLinks, rename: renameLink, remove: removeLink, toggle: toggleLink } = useLinks()

const { startDrag } = useWidgetDnD()

const { t } = useI18n()

const tab = ref<'widgets' | 'groups' | 'links'>('widgets')
const tabItems = computed(() => [
  { value: 'widgets', label: t('library.tabWidgets') },
  { value: 'groups', label: t('library.tabGroups') },
  { value: 'links', label: t('library.tabLinks') }
])

// Refresh every persisted store whenever the panel is opened.
watch(libraryOpen, (v) => {
  if (v) {
    void loadLibrary()
    void loadGroupLibrary()
    void loadLinks()
  }
})

const openCount = computed(() => openGroups.value.length)

// Confirm before permanently deleting saved library entries.
const pendingDelete = ref<LibraryEntry | null>(null)
const pendingDeleteGroup = ref<GroupLibraryEntry | null>(null)

async function confirmDelete() {
  if (pendingDelete.value) await removeFromLibrary(pendingDelete.value.id)
}
async function confirmDeleteGroup() {
  if (pendingDeleteGroup.value) await removeFromGroupLibrary(pendingDeleteGroup.value.id)
}
</script>

<template>
  <aside
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="libraryOpen ? 'w-80 border-l border-default' : 'w-0'"
  >
    <div class="flex h-full w-80 flex-col">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-library" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('library.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('library.close')"
          @click="libraryOpen = false"
        />
      </header>

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-3 py-1.5">
        <UiSegmentedControl :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <!-- ============================ Widgets ============================ -->
        <template v-if="tab === 'widgets'">
          <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('library.onCanvas', { count: openCount }) }}</div>
          <p v-if="!openCount" class="px-1 pb-3 text-[11px] text-dimmed">{{ $t('library.noWidgetsOnScreen') }}</p>
          <div v-else class="flex flex-col gap-1">
            <LibraryRow
              v-for="g in openGroups"
              :key="g.title"
              :title="g.title"
              :subtitle="groupScreens(g)"
              @rename="renameGroup(g, $event)"
              @dragstart="startDrag($event, 'open', g.instances[0]!.widgetId, g.title)"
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

          <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">{{ $t('library.savedWidgets', { count: library.length }) }}</div>
          <p v-if="!library.length" class="px-1 text-[11px] text-dimmed">
            {{ $t('library.savedWidgetsEmpty') }}
          </p>
          <div v-else class="flex flex-col gap-1">
            <LibraryRow
              v-for="entry in library"
              :key="entry.id"
              :title="entry.title"
              :subtitle="$t('library.versionCount', { count: entry.versions.length }, entry.versions.length)"
              @rename="renameLibrary(entry.id, $event)"
              @dragstart="startDrag($event, 'library', entry.id, entry.title)"
            >
              <template #actions>
                <UButton
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  size="xs"
                  square
                  class="opacity-0 transition-opacity group-hover:opacity-100"
                  :aria-label="$t('library.deleteSavedWidget')"
                  @click="pendingDelete = entry"
                />
                <UButton
                  icon="i-lucide-plus"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  square
                  :aria-label="$t('library.addCopyToCanvas')"
                  @click="deployFromLibrary(entry)"
                />
              </template>
            </LibraryRow>
          </div>
        </template>

        <!-- ============================ Groups ============================= -->
        <template v-else-if="tab === 'groups'">
          <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('library.onCanvas', { count: canvasGroups.length }) }}</div>
          <p v-if="!canvasGroups.length" class="px-1 pb-3 text-[11px] text-dimmed">
            {{ $t('library.noGroups') }}
          </p>
          <div v-else class="flex flex-col gap-1">
            <LibraryRow
              v-for="g in canvasGroups"
              :key="g.groupId"
              :draggable="false"
              :title="g.title"
              :subtitle="$t('library.groupWidgetsOnScreen', { count: g.memberCount, name: g.dashboardName }, g.memberCount)"
              @rename="updateGroup(g.groupId, { title: $event }, g.dashboardId)"
            >
              <template #actions>
                <UButton
                  icon="i-lucide-crosshair"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  square
                  class="opacity-0 transition-opacity group-hover:opacity-100"
                  :aria-label="$t('library.goToGroupScreen')"
                  @click="setActive(g.dashboardId)"
                />
              </template>
            </LibraryRow>
          </div>

          <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">{{ $t('library.savedGroups', { count: groupLibrary.length }) }}</div>
          <p v-if="!groupLibrary.length" class="px-1 text-[11px] text-dimmed">
            {{ $t('library.savedGroupsEmpty') }}
          </p>
          <div v-else class="flex flex-col gap-1">
            <LibraryRow
              v-for="entry in groupLibrary"
              :key="entry.id"
              :draggable="false"
              :title="entry.title"
              :subtitle="$t('library.groupWidgetsLayout', { count: entry.members.length, layout: entry.layout }, entry.members.length)"
              @rename="renameGroupLibrary(entry.id, $event)"
            >
              <template #actions>
                <UButton
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  size="xs"
                  square
                  class="opacity-0 transition-opacity group-hover:opacity-100"
                  :aria-label="$t('library.deleteSavedGroup')"
                  @click="pendingDeleteGroup = entry"
                />
                <UButton
                  icon="i-lucide-plus"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  square
                  :aria-label="$t('library.addGroupToCanvas')"
                  @click="deployGroup(entry)"
                />
              </template>
            </LibraryRow>
          </div>
        </template>

        <!-- ============================= Links ============================= -->
        <template v-else>
          <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('library.linksCount', { count: links.length }) }}</div>
          <p v-if="!links.length" class="px-1 text-[11px] text-dimmed">
            {{ $t('library.noLinks') }}
          </p>
          <div v-else class="flex flex-col gap-1">
            <LibraryRow
              v-for="l in links"
              :key="l.id"
              :draggable="false"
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
                  class="opacity-0 transition-opacity group-hover:opacity-100"
                  :aria-label="$t('library.deleteLink')"
                  @click="removeLink(l.id)"
                />
              </template>
            </LibraryRow>
          </div>
        </template>
      </div>
    </div>

    <UiConfirmModal
      :open="!!pendingDelete"
      :title="$t('library.deleteSavedWidgetTitle')"
      :description="pendingDelete
        ? $t('library.deleteSavedWidgetDesc', { title: pendingDelete.title })
        : ''"
      :confirm-label="$t('library.delete')"
      @update:open="(v) => { if (!v) pendingDelete = null }"
      @confirm="confirmDelete"
    />
    <UiConfirmModal
      :open="!!pendingDeleteGroup"
      :title="$t('library.deleteSavedGroupTitle')"
      :description="pendingDeleteGroup
        ? $t('library.deleteSavedGroupDesc', { title: pendingDeleteGroup.title })
        : ''"
      :confirm-label="$t('library.delete')"
      @update:open="(v) => { if (!v) pendingDeleteGroup = null }"
      @confirm="confirmDeleteGroup"
    />
  </aside>
</template>
