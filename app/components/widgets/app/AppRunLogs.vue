<script setup lang="ts">
// A run's log lines: monospace, level-coloured, oldest first. The error (when the run
// ended in one) closes the list so the last thing read is the reason.
import type { AppRunLog } from '~/widgets/apps/api'

defineProps<{
  logs: AppRunLog[]
  error?: string | null
}>()

const { t } = useI18n({ useScope: 'global' })

function levelClass(level: string): string {
  switch (level) {
    case 'error': return 'text-error'
    case 'warn': return 'text-warning'
    case 'debug': return 'text-dimmed'
    default: return 'text-muted'
  }
}

function stamp(time: AppRunLog['time']): string {
  if (time === null || time === undefined) return ''
  const d = new Date(time)
  return Number.isNaN(d.getTime()) ? String(time) : d.toLocaleTimeString()
}
</script>

<template>
  <div class="app-run-logs max-h-64 overflow-auto rounded bg-elevated p-2 font-mono text-[11px] leading-snug">
    <p v-if="!logs.length && !error" class="text-dimmed">{{ t('widget.app.runs.noLogs') }}</p>
    <div
      v-for="(line, i) in logs"
      :key="i"
      class="flex gap-2 whitespace-pre-wrap break-all"
      :class="levelClass(line.level)"
      :data-level="line.level"
    >
      <span v-if="stamp(line.time)" class="shrink-0 opacity-60">{{ stamp(line.time) }}</span>
      <span class="shrink-0 w-10 uppercase opacity-70">{{ line.level }}</span>
      <span class="min-w-0 flex-1">{{ line.message }}</span>
    </div>
    <p v-if="error" class="mt-1 whitespace-pre-wrap break-all text-error">{{ error }}</p>
  </div>
</template>
