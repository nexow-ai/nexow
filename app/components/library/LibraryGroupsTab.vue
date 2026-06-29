<script setup lang="ts">
// The Groups tab of the library panel: groups currently on a canvas ("On canvas")
// plus the persisted group library ("Saved groups"). Reads the shared stores
// directly; the parent only loads them when the panel opens.
import type { GroupLibraryEntry } from '~/utils/widgetDb'

const { dashboards, deployGroup, updateGroup, setActive } = useDashboards()
const { groupLibrary, renameGroupLibrary, removeFromGroupLibrary } = useGroupLibrary()
const { t } = useI18n()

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

// Confirm before permanently deleting saved group entries.
const pendingDeleteGroup = ref<GroupLibraryEntry | null>(null)
async function confirmDeleteGroup() {
  if (pendingDeleteGroup.value) await removeFromGroupLibrary(pendingDeleteGroup.value.id)
}
</script>

<template>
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
