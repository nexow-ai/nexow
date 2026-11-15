<script setup lang="ts">
// A room's next announced live (0211's chat_room_live_schedules), above its thread: what and
// when, how many are going, and "I'm going" — the RSVPs get a reminder ten minutes before
// (rooms_tick) and a notification when it starts. The host can call it off from here.
import { notify } from '~/utils/notify'
import type { ChatRoomSummary } from '~/composables/community/useChatRooms'
import type { Database } from '~/types/database.types'

const props = defineProps<{ room: ChatRoomSummary }>()

const { t, locale } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const auth = useAuth()
const schedule = ref<{ id: string, title: string, startsAt: string, rsvpCount: number, hostId: string } | null>(null)
const going = ref(false)
const busy = ref(false)

async function load(): Promise<void> {
  const id = props.room.nextLiveScheduleId
  if (!id) { schedule.value = null; return }
  const { data } = await supabase.from('chat_room_live_schedules').select('id, title, starts_at, rsvp_count, host_id').eq('id', id).maybeSingle()
  schedule.value = data ? { id: data.id, title: data.title, startsAt: data.starts_at, rsvpCount: data.rsvp_count, hostId: data.host_id } : null
  const uid = auth.userId.value
  if (data && uid) {
    const { data: mine } = await supabase.from('chat_room_live_rsvps').select('schedule_id').eq('schedule_id', data.id).eq('profile_id', uid).maybeSingle()
    going.value = !!mine
  }
}

watch(() => props.room.nextLiveScheduleId, () => void load(), { immediate: true })

const isHost = computed(() => !!schedule.value && schedule.value.hostId === auth.userId.value)
const when = computed(() => schedule.value
  ? new Intl.DateTimeFormat(locale.value, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(schedule.value.startsAt))
  : '')

async function onRsvp(): Promise<void> {
  const s = schedule.value
  if (!s || busy.value) return
  busy.value = true
  try {
    const { data, error } = await supabase.rpc('set_room_live_rsvp', { p_schedule: s.id, p_going: !going.value })
    if (error) {
      notify({ level: 'error', title: t('community.chat.schedule.errors.failed') })
      return
    }
    going.value = !going.value
    schedule.value = { ...s, rsvpCount: typeof data === 'number' ? data : s.rsvpCount }
  } finally {
    busy.value = false
  }
}

async function onCancel(): Promise<void> {
  const s = schedule.value
  if (!s) return
  const { error } = await supabase.rpc('cancel_room_live_schedule', { p_schedule: s.id })
  if (error) notify({ level: 'error', title: t('community.chat.schedule.errors.failed') })
  else schedule.value = null
}
</script>

<template>
  <div v-if="schedule && !room.liveStartedAt" class="flex shrink-0 items-center gap-2 border-b border-default bg-elevated/40 px-3 py-1.5" data-testid="room-schedule-bar">
    <UIcon name="i-lucide-calendar-clock" class="size-3.5 shrink-0 text-primary" />
    <p class="min-w-0 flex-1 truncate text-xs text-default">
      <span class="font-semibold">{{ schedule.title }}</span>
      <span class="text-muted"> · {{ when }} · {{ t('community.chat.schedule.going', { n: schedule.rsvpCount }) }}</span>
    </p>
    <UButton v-if="isHost" size="xs" color="neutral" variant="ghost" @click="onCancel">{{ t('community.chat.schedule.cancel') }}</UButton>
    <UButton
      v-else
      size="xs"
      :color="going ? 'primary' : 'neutral'"
      :variant="going ? 'soft' : 'outline'"
      :icon="going ? 'i-lucide-check' : 'i-lucide-bell-plus'"
      :loading="busy"
      data-testid="room-schedule-rsvp"
      @click="onRsvp"
    >
      {{ going ? t('community.chat.schedule.imGoing') : t('community.chat.schedule.remindMe') }}
    </UButton>
  </div>
</template>
