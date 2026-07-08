<script setup lang="ts">
// The Library tab of the widgets panel: persisted, reusable widget entries.
// Reads the shared stores directly; the parent only loads them when the panel opens.
import type { LibraryEntry } from '~/widgets/db'

const { deployFromLibrary } = useDashboards()
const { library, renameLibrary, removeFromLibrary } = useWidgetLibrary()
const { startDrag, endLibraryDrag } = useWidgetDnD()
const { t } = useI18n()

// Confirm before permanently deleting saved library entries.
const pendingDelete = ref<LibraryEntry | null>(null)
async function confirmDelete() {
  if (pendingDelete.value) await removeFromLibrary(pendingDelete.value.id)
}
</script>

<template>
  <p v-if="!library.length" class="px-1 pt-1 text-[11px] text-dimmed">
    {{ $t('library.savedWidgetsEmpty') }}
  </p>
  <div v-else class="flex flex-col gap-1 pt-1">
    <LibraryRow
      v-for="entry in library"
      :key="entry.id"
      :title="entry.title"
      :subtitle="$t('library.versionCount', { count: entry.versions.length }, entry.versions.length)"
      @rename="renameLibrary(entry.id, $event)"
      @dragstart="startDrag($event, 'library', entry.id, entry.title)"
      @dragend="endLibraryDrag"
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
</template>
