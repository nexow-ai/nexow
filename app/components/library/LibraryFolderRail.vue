<script setup lang="ts">
// The Library's "mailboxes": Todos · Favoritos · Guardadas · the owner's own folders.
//
// Gmail-style: a folder is a label, so dropping a card on one ADDS it there (it stays in
// any other folder it was in), and deleting a folder never deletes a widget. Cards are
// dragged onto a chip with the same drag the canvas already accepts.
import type { LibraryFolder, LibraryView } from '~/widgets/libraryOrganisation'

const props = defineProps<{
  counts: { all: number; favorites: number; saved: number; folders: Record<string, number> }
}>()

const view = defineModel<LibraryView>('view', { required: true })

const emit = defineEmits<{ drop: [folderId: string, entryId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { folders, createFolder, renameFolder, deleteFolder, colorClass } = useLibraryFolders()
const { readDrop } = useWidgetDnD()

// --- Create ------------------------------------------------------------------
const creating = ref(false)
const newName = ref('')
function submitNew() {
  const folder = createFolder(newName.value)
  newName.value = ''
  creating.value = false
  if (folder) view.value = `folder:${folder.id}`
}

// --- Rename / delete (the active folder's menu) --------------------------------
const renaming = ref<LibraryFolder | null>(null)
const renameValue = ref('')
const deleting = ref<LibraryFolder | null>(null)

function startRename(folder: LibraryFolder) {
  renaming.value = folder
  renameValue.value = folder.name
}
function submitRename() {
  if (renaming.value) renameFolder(renaming.value.id, renameValue.value)
  renaming.value = null
}
async function confirmDelete() {
  const folder = deleting.value
  if (!folder) return
  if (view.value === `folder:${folder.id}`) view.value = 'all'
  await deleteFolder(folder.id)
}

function folderMenu(folder: LibraryFolder) {
  return [[
    { label: t('library.org.renameFolder'), icon: 'i-lucide-pencil', onSelect: () => startRename(folder) },
    { label: t('library.org.deleteFolder'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => { deleting.value = folder } }
  ]]
}

// --- Drop a card on a folder ----------------------------------------------------
const dropTarget = ref<string | null>(null)
function onDragOver(e: DragEvent, folderId: string) {
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  dropTarget.value = folderId
}
function onDrop(e: DragEvent, folderId: string) {
  e.preventDefault()
  dropTarget.value = null
  const payload = readDrop(e)
  if (payload?.kind === 'library') emit('drop', folderId, payload.id)
}

const chip = (active: boolean) => active
  ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
  : 'text-muted hover:bg-elevated/70 hover:text-highlighted'
</script>

<template>
  <div class="rail flex shrink-0 items-center gap-1 overflow-x-auto pb-2" data-testid="library-folder-rail">
    <button type="button" class="rail-chip" :class="chip(view === 'all')" data-testid="rail-all" @click="view = 'all'">
      <UIcon name="i-lucide-inbox" class="size-3.5" />
      {{ t('library.org.all') }}
      <span class="rail-count">{{ props.counts.all }}</span>
    </button>
    <button type="button" class="rail-chip" :class="chip(view === 'favorites')" data-testid="rail-favorites" @click="view = 'favorites'">
      <UIcon name="i-lucide-star" class="size-3.5 text-amber-400" />
      {{ t('library.org.favorites') }}
      <span v-if="props.counts.favorites" class="rail-count">{{ props.counts.favorites }}</span>
    </button>
    <button type="button" class="rail-chip" :class="chip(view === 'saved')" data-testid="rail-saved" @click="view = 'saved'">
      <UIcon name="i-lucide-bookmark" class="size-3.5 text-primary" />
      {{ t('library.org.saved') }}
      <span v-if="props.counts.saved" class="rail-count">{{ props.counts.saved }}</span>
    </button>

    <span v-if="folders.length" class="mx-0.5 h-4 w-px shrink-0 bg-(--ui-border)" aria-hidden="true" />

    <div
      v-for="folder in folders"
      :key="folder.id"
      class="rail-chip !pr-1"
      :class="[chip(view === `folder:${folder.id}`), dropTarget === folder.id ? 'rail-chip--drop' : '']"
      data-testid="rail-folder"
      @dragover="onDragOver($event, folder.id)"
      @dragleave="dropTarget = null"
      @drop="onDrop($event, folder.id)"
    >
      <button type="button" class="flex items-center gap-1" @click="view = `folder:${folder.id}`">
        <UIcon name="i-lucide-folder" class="size-3.5" :class="colorClass(folder)" />
        <span class="max-w-28 truncate">{{ folder.name }}</span>
        <span v-if="props.counts.folders[folder.id]" class="rail-count">{{ props.counts.folders[folder.id] }}</span>
      </button>
      <UDropdownMenu v-if="view === `folder:${folder.id}`" :items="folderMenu(folder)" size="xs">
        <button type="button" class="rail-menu" :aria-label="t('library.org.folderOptions')">
          <UIcon name="i-lucide-ellipsis" class="size-3.5" />
        </button>
      </UDropdownMenu>
    </div>

    <UPopover v-model:open="creating">
      <UTooltip :text="t('library.org.newFolder')">
        <button type="button" class="rail-chip text-muted hover:bg-elevated/70 hover:text-highlighted" :aria-label="t('library.org.newFolder')" data-testid="rail-new-folder">
          <UIcon name="i-lucide-folder-plus" class="size-3.5" />
          <span v-if="!folders.length">{{ t('library.org.newFolder') }}</span>
        </button>
      </UTooltip>
      <template #content>
        <form class="flex w-60 items-center gap-1.5 p-2" @submit.prevent="submitNew">
          <UInput v-model="newName" size="xs" autofocus class="min-w-0 flex-1" :placeholder="t('library.org.folderName')" maxlength="40" />
          <UButton type="submit" size="xs" :label="t('library.org.create')" :disabled="!newName.trim()" />
        </form>
      </template>
    </UPopover>
  </div>

  <UiModal
    :open="!!renaming"
    :title="t('library.org.renameFolder')"
    @update:open="(v: boolean) => { if (!v) renaming = null }"
  >
    <template #body>
      <form class="flex items-center gap-2" @submit.prevent="submitRename">
        <UInput v-model="renameValue" autofocus class="min-w-0 flex-1" maxlength="40" />
        <UButton type="submit" :label="t('library.org.renameFolder')" :disabled="!renameValue.trim()" />
      </form>
    </template>
  </UiModal>

  <UiConfirmModal
    :open="!!deleting"
    :title="deleting ? t('library.org.deleteFolderTitle', { name: deleting.name }) : ''"
    :description="t('library.org.deleteFolderDesc')"
    :confirm-label="t('library.org.deleteFolder')"
    @update:open="(v: boolean) => { if (!v) deleting = null }"
    @confirm="confirmDelete"
  />
</template>

<style scoped>
.rail {
  scrollbar-width: none;
}
.rail::-webkit-scrollbar {
  display: none;
}
.rail-chip {
  display: inline-flex;
  height: 1.625rem;
  flex-shrink: 0;
  align-items: center;
  gap: 0.3rem;
  border-radius: 9999px;
  padding: 0 0.625rem;
  font-size: 11px;
  font-weight: 500;
  transition: color 0.12s, background 0.12s, box-shadow 0.12s;
}
.rail-chip--drop {
  background: color-mix(in oklch, var(--ui-primary) 18%, transparent);
  color: var(--ui-text-highlighted);
  box-shadow: inset 0 0 0 1.5px var(--ui-primary);
}
.rail-count {
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
}
.rail-menu {
  display: inline-flex;
  height: 1.125rem;
  width: 1.125rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  color: var(--ui-text-dimmed);
}
.rail-menu:hover {
  background: var(--ui-bg-accented);
  color: var(--ui-text-highlighted);
}
</style>
