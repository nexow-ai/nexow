<script setup lang="ts">
// The Groups tab of the widgets panel: groups on canvas plus the persisted group
// library. Reads the shared stores directly; the parent only loads them when open.
import type { GroupLibraryEntry } from '~/widgets/db'

const { dashboards, activeDashboard, addWidget, deployGroup, updateGroup, setActive } = useDashboards()
const { groupLibrary, renameGroupLibrary, removeFromGroupLibrary } = useGroupLibrary()
const { layout, gridClass } = useLibraryLayout()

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

const isEmpty = computed(() => !canvasGroups.value.length && !groupLibrary.value.length)

// Confirm before permanently deleting saved group entries.
const pendingDeleteGroup = ref<GroupLibraryEntry | null>(null)
async function confirmDeleteGroup() {
  if (pendingDeleteGroup.value) await removeFromGroupLibrary(pendingDeleteGroup.value.id)
}

function createWidget() {
  addWidget(activeDashboard.value?.id)
}
</script>

<template>
  <LibraryWelcomePanel
    v-if="isEmpty"
    icon="i-lucide-group"
    title-key="library.welcome.groups.title"
    body-key="library.welcome.groups.body"
    action-label-key="library.welcome.groups.action"
    hint-key="library.welcome.groups.hint"
    @action="createWidget"
  />

  <template v-else>
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('library.onCanvas', { count: canvasGroups.length }) }}</div>
    <LibraryWelcomePanel
      v-if="!canvasGroups.length"
      icon="i-lucide-group"
      title-key="library.welcome.groups.title"
      body-key="library.welcome.groups.body"
      action-label-key="library.welcome.groups.action"
      hint-key="library.welcome.groups.hint"
      class="mb-3"
      @action="createWidget"
    />
    <div v-else :class="gridClass">
      <LibraryRow
        v-for="g in canvasGroups"
        :key="g.groupId"
        :draggable="false"
        :layout="layout"
        icon="i-lucide-group"
        :title="g.title"
        :meta="$t('library.groupWidgetsOnScreen', { count: g.memberCount, name: g.dashboardName }, g.memberCount)"
        @rename="updateGroup(g.groupId, { title: $event }, g.dashboardId)"
      >
        <template #actions>
          <UButton
            icon="i-lucide-crosshair"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            :aria-label="$t('library.goToGroupScreen')"
            @click="setActive(g.dashboardId)"
          />
        </template>
      </LibraryRow>
    </div>

    <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">{{ $t('library.savedGroups', { count: groupLibrary.length }) }}</div>
    <LibraryWelcomePanel
      v-if="!groupLibrary.length"
      icon="i-lucide-archive"
      title-key="library.welcome.savedGroups.title"
      body-key="library.welcome.savedGroups.body"
      hint-key="library.welcome.savedGroups.hint"
    />
    <div v-else :class="gridClass">
      <LibraryRow
        v-for="entry in groupLibrary"
        :key="entry.id"
        :draggable="false"
        :layout="layout"
        icon="i-lucide-group"
        :title="entry.title"
        :meta="$t('library.groupWidgetsLayout', { count: entry.members.length, layout: entry.layout }, entry.members.length)"
        @rename="renameGroupLibrary(entry.id, $event)"
      >
        <template #actions>
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="3xs"
            square
            class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            :aria-label="$t('library.deleteSavedGroup')"
            @click="pendingDeleteGroup = entry"
          />
          <UButton
            icon="i-lucide-plus"
            color="neutral"
            variant="soft"
            size="3xs"
            square
            :aria-label="$t('library.addGroupToCanvas')"
            @click="deployGroup(entry)"
          />
        </template>
      </LibraryRow>
    </div>
  </template>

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
</template>
