<script setup lang="ts">
// One call, drawn as a line inside a DM / group thread: direction + outcome + duration, a Kwami
// note when she sat in, and her summary + action items on tap. Read-only — calling back lives in
// the thread header.
import { callSummary, type ThreadCall } from '~/utils/community/threadCalls'

const props = defineProps<{ call: ThreadCall }>()
const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const open = ref(false)

const mine = computed(() => props.call.initiator_id === auth.userId.value)
const icon = computed(() => {
  const c = props.call
  if (c.status === 'missed') return 'i-lucide-phone-missed'
  if (c.status === 'declined' || c.status === 'cancelled') return 'i-lucide-phone-off'
  if (c.media === 'video') return 'i-lucide-video'
  return mine.value ? 'i-lucide-phone-outgoing' : 'i-lucide-phone-incoming'
})
const label = computed(() => {
  const c = props.call
  const base = c.kind === 'group' ? t('account.messages.calls.history.group') : t(`account.messages.calls.${c.media === 'video' ? 'startVideo' : 'startAudio'}`)
  return `${base} · ${t(`account.messages.calls.history.${c.status}`)}`
})
const meta = computed(() => {
  const c = props.call
  const parts: string[] = []
  if (c.answered_at && c.ended_at) {
    const s = Math.max(0, Math.round((Date.parse(c.ended_at) - Date.parse(c.answered_at)) / 1000))
    parts.push(t('account.messages.calls.history.duration', { m: Math.floor(s / 60), s: s % 60 }))
  }
  parts.push(new Date(c.started_at).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' }))
  return parts.join(' · ')
})
const summary = computed(() => callSummary(props.call))
</script>

<template>
  <li class="my-1.5 flex justify-center" :data-testid="`thread-call-${call.id}`">
    <div class="max-w-[90%] rounded-xl border border-default bg-elevated/50 px-3 py-1.5 text-center">
      <button type="button" class="flex items-center justify-center gap-1.5 text-[11px] text-muted" :disabled="!summary" @click="open = !open">
        <UIcon :name="icon" class="size-3.5" :class="call.status === 'missed' ? 'text-error' : 'text-primary'" />
        <span class="font-medium text-highlighted">{{ label }}</span>
        <span class="text-dimmed">{{ meta }}</span>
        <span v-if="call.kwami_mode !== 'off'" class="inline-flex items-center gap-0.5 text-primary">
          <UIcon name="i-lucide-bot" class="size-3" />{{ t('account.messages.calls.history.withKwami') }}
        </span>
        <UIcon v-if="summary" :name="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3 text-dimmed" />
      </button>
      <div v-if="summary && open" class="mt-1.5 space-y-1 border-t border-default pt-1.5 text-left text-[11px]">
        <p class="text-toned">{{ summary.summary }}</p>
        <template v-if="summary.items.length">
          <p class="font-semibold text-highlighted">{{ t('account.messages.calls.history.actionItems') }}</p>
          <ul class="list-disc space-y-0.5 pl-4 text-toned">
            <li v-for="(item, i) in summary.items" :key="i">{{ item }}</li>
          </ul>
        </template>
      </div>
    </div>
  </li>
</template>
