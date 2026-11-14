<script setup lang="ts">
// "Pin a live screen" for a room's moderators (0212): pick one of your own live shared
// screens and everyone who can read the room watches it, read-only. The warning says what
// that means — the widgets' state and data become visible to the room (never your
// connections, and never the screen's AI conversation).
import { notify } from '~/utils/notify'
import { useScreenCollab } from '~/composables/collab/useScreenCollab'
import type { Database } from '~/types/database.types'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ roomId: string }>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const collab = useScreenCollab()
const busy = ref<string | null>(null)

watch(open, (isOpen) => { if (isOpen) void collab.refresh(true) }, { immediate: true })
const sessions = computed(() => collab.owned.value.filter((s) => s.status === 'live'))

const ERRORS: Record<string, string> = { not_your_screen: 'notYours', screen_not_live: 'notLive', not_allowed: 'notAllowed', main_room: 'mainRoom' }

async function attach(sessionId: string): Promise<void> {
  busy.value = sessionId
  try {
    const { error } = await supabase.rpc('attach_room_screen', { p_room: props.roomId, p_session: sessionId })
    if (error) {
      const key = Object.keys(ERRORS).find((k) => (error.message ?? '').includes(k))
      notify({ level: 'error', title: t(`community.chat.screen.errors.${key ? ERRORS[key] : 'failed'}`) })
      return
    }
    notify({ level: 'success', title: t('community.chat.screen.attached') })
    open.value = false
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.chat.screen.attachTitle')" :description="t('community.chat.screen.attachWarning')">
    <template #body>
      <div class="flex flex-col gap-1.5" data-testid="room-attach-screen">
        <p v-if="!sessions.length" class="text-sm text-muted">{{ t('community.chat.screen.noSessions') }}</p>
        <button
          v-for="s in sessions"
          :key="s.id"
          type="button"
          class="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left ring-1 ring-default transition hover:bg-elevated"
          :disabled="!!busy"
          @click="attach(s.id)"
        >
          <UIcon name="i-lucide-monitor" class="size-4 text-primary" />
          <span class="min-w-0 flex-1 truncate text-sm text-default">{{ s.title || t('community.chat.screen.title') }}</span>
          <UIcon v-if="busy === s.id" name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
        </button>
      </div>
    </template>
  </UiModal>
</template>
