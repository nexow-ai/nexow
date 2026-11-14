<script setup lang="ts">
// "Live now" on Discover (0211's live_rooms_now): public rooms whose owner is on air right
// now, hosts the viewer follows first, as a row of the phone-shaped room cards. Tapping one
// opens the room (Community → Rooms), where the stage offers Watch. Absent when nothing's
// live — or before 0211 reaches the database.
import type { Database } from '~/types/database.types'

interface LiveRoom {
  roomId: string
  title: string
  coverUrl: string | null
  coverKind: 'image' | 'video' | null
  category: string | null
  memberCount: number
  liveStartedAt: string
  hostName: string | null
}

const emit = defineEmits<{ open: [roomId: string] }>()
const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const rooms = ref<LiveRoom[]>([])

async function load(): Promise<void> {
  const { data, error } = await supabase.rpc('live_rooms_now', { p_limit: 12 })
  if (error) return
  rooms.value = (data ?? []).map((r) => ({
    roomId: r.room_id,
    title: r.title,
    coverUrl: r.cover_url,
    coverKind: r.cover_kind as 'image' | 'video' | null,
    category: r.category,
    memberCount: r.member_count,
    liveStartedAt: r.live_started_at,
    hostName: r.host_name
  }))
}

let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  void load()
  // A minute is plenty: a live lasts a while, and the card says LIVE from the room row.
  timer = setInterval(() => void load(), 60_000)
})
onBeforeUnmount(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <section v-if="rooms.length" class="flex flex-col gap-2" data-testid="live-rooms-rail">
    <h3 class="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-muted">
      <span class="size-1.5 rounded-full bg-red-500" />{{ t('community.chat.live.discover') }}
    </h3>
    <div class="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
      <div v-for="(room, i) in rooms" :key="room.roomId" class="w-32 shrink-0">
        <CommunityRoomCard
          :room="{ id: room.roomId, title: room.title, description: room.hostName, coverUrl: room.coverUrl, coverKind: room.coverKind,
                   memberCount: room.memberCount, onlineCount: 0, assetCount: 0, messageCount: 0, liveStartedAt: room.liveStartedAt, category: room.category }"
          :index="i"
          @open="emit('open', room.roomId)"
        />
      </div>
    </div>
  </section>
</template>
