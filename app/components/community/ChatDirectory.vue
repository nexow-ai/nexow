<script setup lang="ts">
// Global public-room directory — Community Chat's "browse and join" surface.
// No precedent elsewhere in this codebase: dm_groups has no directory concept
// at all, since it's closed at creation. Rooms show as the same phone-shaped cards
// as "My rooms" (CommunityRoomCard), with Join / Open on the card.
import { notify } from '~/utils/notify'
import { useChatRoomDirectory, type ChatRoomDirectoryEntry, type DirectorySort } from '~/composables/community/useChatRoomDirectory'
import { ROOM_CATEGORIES, ROOM_CATEGORY_ICONS, type RoomCategory } from '~/community/roomCategories'
import { useChatRooms } from '~/composables/community/useChatRooms'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'

const emit = defineEmits<{ open: [roomId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { rooms, loading, loadingMore, sort, category, sortable, search, loadMore, startLive, stopLive } = useChatRoomDirectory()

// Order and category (0210's chat_room_directory; hidden until it exists).
const SORTS: DirectorySort[] = ['active', 'live', 'new']
function onSort(next: DirectorySort) {
  if (next !== sort.value) void search(q.value, { sort: next })
}
function onCategory(next: RoomCategory | null) {
  void search(q.value, { category: next === category.value ? null : next })
}
const { joinRoom } = useChatRooms()
const joiningId = ref<string | null>(null)
const q = ref('')

const scroller = ref<HTMLElement | null>(null)
const { columns: fitted } = useGridColumns(scroller, { minCardPx: 150, gapPx: 8, max: 6 })
const gridStyle = computed(() => ({ gridTemplateColumns: `repeat(${Math.max(2, fitted.value)}, minmax(0, 1fr))` }))

/** A directory row, as the card reads a room (the directory only lists public rooms). */
function cardOf(room: ChatRoomDirectoryEntry) {
  return { ...room, kind: 'public' as const }
}

onMounted(() => {
  void search('')
  startLive()
})
onBeforeUnmount(stopLive)

let debounceTimer: ReturnType<typeof setTimeout> | null = null
function onInput(value: string) {
  q.value = value
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => { void search(value) }, 300)
}

async function onJoin(roomId: string) {
  joiningId.value = roomId
  try {
    const { error } = await joinRoom(roomId)
    if (error) {
      notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
      return
    }
    emit('open', roomId)
  } finally {
    joiningId.value = null
  }
}

function onScroll(event: Event) {
  const el = event.target as HTMLElement
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) void loadMore()
}
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="flex shrink-0 flex-col gap-2 border-b border-default p-2">
      <UInput
        :model-value="q"
        icon="i-lucide-search"
        size="sm"
        :placeholder="t('community.chat.directory.searchPlaceholder')"
        @update:model-value="onInput(String($event ?? ''))"
      />
      <template v-if="sortable">
        <!-- Same language as Discover's filters: the sort is one segmented pill,
             the categories are quiet labels until one is picked. Boxed and
             coloured one by one, they were the loudest thing in the panel. -->
        <div
          class="flex w-fit gap-0.5 rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default"
          role="tablist"
          :aria-label="t('community.chat.directory.sortLabel')"
        >
          <button
            v-for="s in SORTS"
            :key="s"
            type="button"
            class="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors"
            :class="sort === s ? 'bg-default text-highlighted shadow-xs ring-1 ring-default' : 'text-muted hover:text-highlighted'"
            role="tab"
            :aria-selected="sort === s"
            :data-testid="`directory-sort-${s}`"
            @click="onSort(s)"
          >
            <UIcon :name="s === 'live' ? 'i-lucide-radio' : s === 'new' ? 'i-lucide-sparkle' : 'i-lucide-flame'" class="size-3.5" />
            {{ t(`community.chat.directory.sort.${s}`) }}
          </button>
        </div>
        <div class="-mx-2 flex gap-0.5 overflow-x-auto px-2 pb-0.5" data-testid="directory-categories">
          <button
            v-for="c in ROOM_CATEGORIES"
            :key="c"
            type="button"
            class="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs transition-colors"
            :class="category === c
              ? 'bg-primary/12 font-medium text-primary ring-1 ring-inset ring-primary/40'
              : 'text-muted hover:bg-elevated hover:text-highlighted'"
            :aria-pressed="category === c"
            @click="onCategory(c)"
          >
            <UIcon :name="ROOM_CATEGORY_ICONS[c]" class="size-3.5" :class="category === c ? '' : 'text-dimmed'" />{{ t(`community.chat.categories.${c}`) }}
          </button>
        </div>
      </template>
    </div>

    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto p-2" @scroll.passive="onScroll">
      <div v-if="loading && !rooms.length" class="flex justify-center py-6">
        <UiLoadingSkeleton />
      </div>
      <p v-else-if="!rooms.length" class="p-6 text-center text-sm text-dimmed">
        {{ t('community.chat.directory.empty') }}
      </p>
      <ul v-else class="grid gap-2" :style="gridStyle">
        <li v-for="(room, i) in rooms" :key="room.id">
          <CommunityRoomCard :room="cardOf(room)" :index="i" @open="room.isMember ? emit('open', room.id) : onJoin(room.id)">
            <template #action>
              <UButton
                v-if="room.isMember"
                :label="t('community.chat.directory.open')"
                color="neutral"
                variant="soft"
                size="xs"
                block
                class="rounded-full"
                @click="emit('open', room.id)"
              />
              <UButton
                v-else
                :label="t('community.chat.directory.join')"
                color="primary"
                size="xs"
                block
                class="rounded-full"
                :loading="joiningId === room.id"
                @click="onJoin(room.id)"
              />
            </template>
          </CommunityRoomCard>
        </li>
      </ul>
      <div v-if="loadingMore" class="flex justify-center py-2">
        <UiLoadingSkeleton />
      </div>
    </div>
  </div>
</template>
