<script setup lang="ts">
// Account → Notices: the device-local history of every toast the app has shown
// (recorded by the notify sink, see useNoticeHistory). A plain read-only log —
// newest first, level icon + title + description + when — with a two-step
// clear like the notifications inbox.
import type { NotifyLevel } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { entries, clear } = useNoticeHistory()

const LEVEL_ICON: Record<NotifyLevel, string> = {
  error: 'i-lucide-circle-alert',
  warn: 'i-lucide-triangle-alert',
  success: 'i-lucide-circle-check',
  info: 'i-lucide-info'
}

const LEVEL_CLASS: Record<NotifyLevel, string> = {
  error: 'text-error',
  warn: 'text-warning',
  success: 'text-success',
  info: 'text-info'
}

// Clearing the log is destructive → the button asks once (reverts after 3s).
const confirmingClear = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
function onClear() {
  if (!confirmingClear.value) {
    confirmingClear.value = true
    confirmTimer = setTimeout(() => {
      confirmingClear.value = false
      confirmTimer = null
    }, 3000)
    return
  }
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmTimer = null
  confirmingClear.value = false
  clear()
}
onBeforeUnmount(() => {
  if (confirmTimer) clearTimeout(confirmTimer)
})

function relativeTime(at: number): string {
  const secs = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (secs < 60) return t('account.notices.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(at).toLocaleDateString()
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-start justify-between gap-2 px-1">
      <p class="text-xs text-muted">{{ t('account.notices.hint') }}</p>
      <UTooltip v-if="entries.length" :text="t('account.notices.clear')">
        <UButton
          icon="i-lucide-trash-2"
          :label="confirmingClear ? t('account.notices.clearConfirm') : undefined"
          :color="confirmingClear ? 'error' : 'neutral'"
          :variant="confirmingClear ? 'soft' : 'ghost'"
          size="3xs"
          :square="!confirmingClear"
          :aria-label="t('account.notices.clear')"
          @click="onClear"
        />
      </UTooltip>
    </div>

    <div v-if="!entries.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-bell-off" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ t('account.notices.empty') }}</p>
    </div>

    <ul v-else class="flex flex-col">
      <li
        v-for="entry in entries"
        :key="entry.id"
        class="flex items-start gap-2 border-b border-default px-1 py-2.5 last:border-b-0"
      >
        <UIcon :name="LEVEL_ICON[entry.level]" class="mt-0.5 size-3.5 shrink-0" :class="LEVEL_CLASS[entry.level]" />
        <div class="min-w-0 flex-1">
          <p class="text-xs font-medium leading-5 text-highlighted">{{ entry.title }}</p>
          <p v-if="entry.description" class="text-xs leading-5 text-muted">{{ entry.description }}</p>
        </div>
        <span class="shrink-0 pt-0.5 text-[10px] text-dimmed">{{ relativeTime(entry.at) }}</span>
      </li>
    </ul>
  </div>
</template>
