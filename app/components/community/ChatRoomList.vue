<script setup lang="ts">
// "My rooms" for Community Chat: a grid of phone-shaped room cards (CommunityRoomCard) — Main
// pinned first (see useChatRooms), then joined public/private rooms by recent activity, each
// filled with its picture or video. Columns follow the width the tab really has (panel strip,
// maximized sheet), like the Discover mosaic. A room's owner can give it a new cover right
// from its card.
import { notify } from '~/utils/notify'
import { useChatRooms, type ChatRoomSummary } from '~/composables/community/useChatRooms'
import { useChatMediaUpload } from '~/composables/community/useChatMediaUpload'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'

const emit = defineEmits<{ open: [room: ChatRoomSummary]; browse: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { rooms, loading, setRoomCover } = useChatRooms()
const { uploadRoomCover } = useChatMediaUpload()

const scroller = ref<HTMLElement | null>(null)
const { columns: fitted } = useGridColumns(scroller, { minCardPx: 150, gapPx: 8, max: 6 })
const gridStyle = computed(() => ({ gridTemplateColumns: `repeat(${Math.max(2, fitted.value)}, minmax(0, 1fr))` }))

/** By members role — ownership moves when an owner leaves (creator_id doesn't). */
function isOwner(room: ChatRoomSummary): boolean {
  return room.kind !== 'main' && room.viewerRole === 'owner'
}

const uploadingId = ref<string | null>(null)
async function changeCover(room: ChatRoomSummary, file: File) {
  const uid = auth.userId.value
  if (!uid || uploadingId.value) return
  uploadingId.value = room.id
  try {
    const uploaded = await uploadRoomCover(file, uid)
    if (uploaded.error || !uploaded.url || !uploaded.kind) {
      notify({ level: 'error', title: t(`community.chat.media.${uploaded.error ?? 'failed'}`) })
      return
    }
    const { error } = await setRoomCover(room.id, { url: uploaded.url, kind: uploaded.kind })
    if (error) notify({ level: 'error', title: t('community.chat.card.coverFailed') })
  } finally {
    uploadingId.value = null
  }
}
</script>

<template>
  <div ref="scroller" class="h-full overflow-y-auto p-2" data-testid="room-grid">
    <div v-if="loading && !rooms.length" class="flex justify-center py-6">
      <UiLoadingSkeleton />
    </div>
    <ul v-else class="grid gap-2" :style="gridStyle">
      <li v-for="(room, i) in rooms" :key="room.id">
        <CommunityRoomCard
          :room="room"
          :index="i"
          :editable="isOwner(room)"
          :uploading="uploadingId === room.id"
          @open="emit('open', room)"
          @change-cover="(file: File) => changeCover(room, file)"
        />
      </li>
      <!-- The grid's last tile says there is more out there: your rooms are only
           the ones you joined, and the public directory sat behind a small grey
           button in the corner that nobody noticed. -->
      <li>
        <button
          type="button"
          class="group/discover flex aspect-[9/16] w-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-default p-4 text-center transition-colors hover:border-primary/60 hover:bg-primary/5"
          data-testid="rooms-discover-tile"
          @click="emit('browse')"
        >
          <span class="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary transition-transform group-hover/discover:scale-110">
            <UIcon name="i-lucide-compass" class="size-6" />
          </span>
          <span class="text-sm font-semibold text-highlighted">{{ t('community.chat.directory.discoverTitle') }}</span>
          <span class="text-xs text-muted">{{ t('community.chat.directory.discoverHint') }}</span>
        </button>
      </li>
    </ul>
  </div>
</template>
