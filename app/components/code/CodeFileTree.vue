<script setup lang="ts">
// The Code tab's file explorer.
//
// Shown for EVERY widget, including the single-file ones that are still the overwhelming
// majority: a widget IS a repo, and a sidebar that appears only once a second file exists
// would make that a hidden mode nobody discovers. A legacy widget simply shows one row.
//
// All the shape logic lives in ~/widgets/fileTree (pure, unit-tested). This file is the
// UTree wiring, which has three sharp edges worth naming since none of them fail loudly:
//
//  1. `:get-key` is MANDATORY. UTree's default key is the item LABEL, so `index.js` and
//     `src/index.js` would collide into a single node and expansion state would jump.
//  2. UTree's `v-model` holds the ITEM OBJECT, not the key — it forwards to reka-ui's
//     TreeRoot, whose TreeItem takes `:value="item"`. Binding a path string selects
//     nothing at all, silently.
//  3. A folder row is expressed by OMITTING `icon`: UTree draws its folder glyph and
//     chevron only when `icon` is absent and `children` is non-empty.
import { buildFileTree, findTreeItem, allDirPaths, type FileTreeItem } from '~/widgets/fileTree'
import type { WidgetFile } from '~/widgets/files'

const props = withDefaults(
  defineProps<{
    files: WidgetFile[]
    /** Selected path. */
    modelValue: string | null
    /** Paths with unsaved editor edits. */
    dirtyPaths?: string[]
    /** Path the agent is writing right now. */
    streamingPath?: string | null
  }>(),
  { dirtyPaths: () => [], streamingPath: null }
)

const emit = defineEmits<{
  'update:modelValue': [path: string]
  /** The header was clicked — the host collapses the pane. */
  collapse: []
}>()

const { t } = useI18n({ useScope: 'global' })

const items = computed<FileTreeItem[]>(() =>
  buildFileTree(props.files, { dirty: props.dirtyPaths, streaming: props.streamingPath })
)

// Directories start open: a widget has a handful of files, and a collapsed tree hides the
// one thing this pane exists to show.
const expanded = ref<string[]>([])
watch(
  items,
  (next) => {
    const dirs = allDirPaths(next)
    // Union rather than replace, so a directory the reader collapsed stays collapsed when
    // an unrelated file is added.
    const known = new Set(expanded.value)
    expanded.value = [...expanded.value, ...dirs.filter((d) => !known.has(d))]
  },
  { immediate: true }
)

const selected = computed(() => findTreeItem(items.value, props.modelValue))

function onSelect(item: unknown) {
  const it = item as FileTreeItem | undefined
  // Folders are selectable in UTree too — without this guard, clicking `lib/` would blank
  // the editor rather than just expanding the row.
  if (it?.kind !== 'file') return
  emit('update:modelValue', it.path)
}
</script>

<template>
  <div class="code-file-tree flex h-full min-h-0 flex-col">
    <button
      type="button"
      class="flex w-full shrink-0 items-center gap-1.5 rounded px-1.5 py-1 text-[10px] font-medium uppercase tracking-wide text-dimmed transition-colors hover:bg-elevated hover:text-muted"
      :title="t('widget.code.hideFiles')"
      :aria-label="t('widget.code.hideFiles')"
      @click="emit('collapse')"
    >
      <UIcon name="i-lucide-folder-tree" class="size-3 shrink-0" />
      <span class="truncate">{{ t('widget.code.files') }}</span>
      <span class="ml-auto tabular-nums">{{ files.length }}</span>
      <UIcon name="i-lucide-chevrons-left" class="size-3 shrink-0 opacity-60" />
    </button>
    <div class="min-h-0 flex-1 overflow-auto">
      <UTree
        :items="items"
        :get-key="(i: FileTreeItem) => i.path"
        :model-value="selected"
        :expanded="expanded"
        size="xs"
        color="neutral"
        :ui="{ link: 'text-[11px] py-1', linkLabel: 'truncate' }"
        @update:model-value="onSelect"
        @update:expanded="expanded = $event"
      >
        <template #item-trailing="{ item }">
          <UIcon
            v-if="(item as FileTreeItem).streaming"
            name="i-lucide-loader-circle"
            class="size-3 animate-spin text-primary"
            :aria-label="t('widget.code.writingFile')"
          />
          <span
            v-else-if="(item as FileTreeItem).dirty"
            class="size-1.5 rounded-full bg-primary"
            :aria-label="t('widget.code.unsavedFile')"
          />
          <span
            v-else-if="(item as FileTreeItem).isEntry"
            class="rounded bg-elevated px-1 text-[9px] uppercase tracking-wide text-dimmed"
          >{{ t('widget.code.entryBadge') }}</span>
        </template>
      </UTree>
    </div>
  </div>
</template>
