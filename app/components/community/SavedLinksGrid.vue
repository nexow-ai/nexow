<script setup lang="ts">
// "Saved" — every link pulled in from another platform, across every board,
// newest first. Boards answer "what did I collect about X"; this answers "what
// did I save last night", which is the question you actually have after a week
// of sharing reels in from the phone.
//
// Same mosaic grammar and the same tile as a board, so a reel plays here too.
const { t } = useI18n({ useScope: 'global' })
const boardsStore = useProfileBoards()

const emit = defineEmits<{ scroll: [event: Event] }>()

const items = computed(() => boardsStore.savedLinks.value)

function boardTitle(boardId: string): string {
  return boardsStore.boards.value.find((board) => board.id === boardId)?.title ?? ''
}

onMounted(() => {
  void boardsStore.loadSavedLinks()
})
</script>

<template>
  <div class="saved-scroller min-h-0 flex-1 overflow-y-auto" @scroll="emit('scroll', $event)">
    <div
      v-if="boardsStore.loading.value && !items.length"
      class="flex justify-center py-8"
    >
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
    </div>

    <div
      v-else-if="!items.length"
      class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
    >
      <UIcon name="i-lucide-bookmark" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ t('community.saveLink.savedEmpty') }}</p>
      <p class="max-w-xs text-xs text-dimmed">{{ t('community.saveLink.savedEmptyHint') }}</p>
    </div>

    <div v-else class="saved-grid grid grid-cols-3 gap-0.5 p-0.5 [grid-auto-flow:dense]">
      <div
        v-for="item in items"
        :key="item.id"
        class="group relative overflow-hidden rounded-sm bg-elevated/40"
        :class="[item.span_x === 2 ? 'col-span-2' : '', item.span_y === 2 ? 'row-span-2' : '']"
      >
        <CommunityLinkTile :item="item" />
        <span
          v-if="boardTitle(item.board_id)"
          class="pointer-events-none absolute left-1 top-1 z-10 max-w-[80%] truncate rounded bg-default/85 px-1.5 py-0.5 text-[10px] font-medium text-muted opacity-0 transition-opacity group-hover:opacity-100"
        >{{ boardTitle(item.board_id) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.saved-scroller {
  container-type: inline-size;
}

/* Same track math as the board mosaic: one row = one column inside 2px padding
   + 2 × 2px gaps, so spans stay aligned and 1×1 tiles stay square. */
.saved-grid {
  grid-auto-rows: calc((100cqw - 0.5rem) / 3);
}
</style>
