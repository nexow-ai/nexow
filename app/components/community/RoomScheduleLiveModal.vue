<script setup lang="ts">
// "Schedule a live" for a room's owner (0211): a title and a time, from 5 minutes to 30 days
// ahead. The room's card then counts down, readers can RSVP, and the RSVPs are reminded ten
// minutes before. Going live within the hour around that time keeps the appointment.
import { notify } from '~/utils/notify'
import type { Database } from '~/types/database.types'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ roomId: string }>()
const emit = defineEmits<{ scheduled: [] }>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const title = ref('')
const at = ref('')
const saving = ref(false)

/** A datetime-local value (local time, minutes) for `d`. */
function localValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

watch(open, (isOpen) => {
  if (!isOpen) return
  title.value = ''
  const next = new Date(Date.now() + 60 * 60 * 1000)
  next.setMinutes(0, 0, 0)
  at.value = localValue(next)
})

const min = computed(() => localValue(new Date(Date.now() + 6 * 60 * 1000)))
const max = computed(() => localValue(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)))
const canSave = computed(() => title.value.trim().length > 0 && !!at.value && !saving.value)

const ERRORS: Record<string, string> = {
  invalid_time: 'invalidTime',
  too_many_scheduled: 'tooMany',
  rate_limited: 'rateLimited',
  not_owner: 'notOwner'
}

async function onSave(): Promise<void> {
  if (!canSave.value) return
  saving.value = true
  try {
    const startsAt = new Date(at.value).toISOString()
    const { error } = await supabase.rpc('schedule_room_live', { p_room: props.roomId, p_title: title.value.trim(), p_starts_at: startsAt })
    if (error) {
      const key = Object.keys(ERRORS).find((k) => (error.message ?? '').includes(k))
      notify({ level: 'error', title: t(`community.chat.schedule.errors.${key ? ERRORS[key] : 'failed'}`) })
      return
    }
    notify({ level: 'success', title: t('community.chat.schedule.scheduled') })
    open.value = false
    emit('scheduled')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.chat.schedule.title')" :description="t('community.chat.schedule.description')">
    <template #body>
      <div class="flex flex-col gap-3" data-testid="room-schedule-modal">
        <UInput v-model="title" :placeholder="t('community.chat.schedule.titlePlaceholder')" :maxlength="120" size="sm" />
        <input
          v-model="at"
          type="datetime-local"
          :min="min"
          :max="max"
          class="rounded-md bg-elevated px-2.5 py-1.5 text-sm text-default ring-1 ring-default focus:outline-none focus:ring-primary"
          data-testid="room-schedule-at"
        >
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" size="sm" @click="open = false">{{ t('community.chat.live.setup.cancel') }}</UButton>
          <UButton color="primary" size="sm" icon="i-lucide-calendar-plus" :loading="saving" :disabled="!canSave" data-testid="room-schedule-save" @click="onSave">
            {{ t('community.chat.schedule.save') }}
          </UButton>
        </div>
      </div>
    </template>
  </UiModal>
</template>
