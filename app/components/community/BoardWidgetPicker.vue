<script setup lang="ts">
// Pick a saved library widget to drop onto a moodboard. Lists the widget
// library (drafts skipped — nothing runnable to show) and snapshots the active
// version into the board via useProfileBoards.addWidgetItem.
import { notify } from '~/utils/notify'
import { isDraftEntry, type LibraryEntry } from '~/widgets/db'

const props = defineProps<{ boardId: string }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const { library, loadLibrary } = useWidgetLibrary()
const boardsStore = useProfileBoards()

const adding = ref<string | null>(null)

watch(open, (isOpen) => {
  if (isOpen) void loadLibrary()
})

const entries = computed(() => library.value.filter((entry) => !isDraftEntry(entry)))

async function pick(entry: LibraryEntry) {
  if (adding.value) return
  adding.value = entry.id
  const { error } = await boardsStore.addWidgetItem(props.boardId, entry)
  adding.value = null
  if (error === 'widgetLimit') {
    notify({ level: 'info', title: t('community.boards.widgetLimit') })
    return
  }
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.boards.addWidgetFailed') })
    return
  }
  if (!error) open.value = false
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.boards.addWidget')">
    <template #body>
      <p v-if="!entries.length" class="text-xs text-muted">
        {{ t('community.compose.noWidgets') }}
      </p>
      <ul v-else class="flex max-h-80 flex-col gap-1 overflow-y-auto">
        <li v-for="entry in entries" :key="entry.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md border border-default px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-elevated"
            :disabled="adding !== null"
            @click="pick(entry)"
          >
            <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
            <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">{{ entry.title }}</span>
            <UIcon
              v-if="adding === entry.id"
              name="i-lucide-loader-circle"
              class="size-4 shrink-0 animate-spin text-muted"
            />
            <UIcon v-else name="i-lucide-plus" class="size-4 shrink-0 text-muted" />
          </button>
        </li>
      </ul>
    </template>
  </UiModal>
</template>
