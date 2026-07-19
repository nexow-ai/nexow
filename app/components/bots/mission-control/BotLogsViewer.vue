<script setup lang="ts">
// Renders the buffered log lines of a run — the same {level, message, time} shape
// whether it comes from a historical bot_runs row or a just-returned RunResult (see
// server/utils/botRuntime.ts RunLog). Error lines glow red; a run-level error is
// surfaced on top. Terminal-styled, monospace.
interface LogLine {
  level?: string
  message: string
  time?: number
}

defineProps<{
  logs: LogLine[]
  error?: string | null
}>()

const { t } = useI18n({ useScope: 'global' })

function fmtTime(ms?: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  return d.toLocaleTimeString(undefined, { hour12: false })
}
</script>

<template>
  <div class="logs min-h-0 overflow-y-auto rounded-lg border border-default bg-elevated/30 p-2 font-mono text-[11px] leading-relaxed">
    <p v-if="error" class="mb-1 text-error">{{ error }}</p>
    <p v-if="!logs.length && !error" class="text-dimmed">{{ t('bots.mc.logs.empty') }}</p>
    <div
      v-for="(l, i) in logs"
      :key="i"
      class="flex gap-2"
      :class="l.level === 'error' ? 'text-error' : 'text-muted'"
    >
      <span v-if="l.time" class="shrink-0 text-dimmed tabular-nums">{{ fmtTime(l.time) }}</span>
      <span class="min-w-0 whitespace-pre-wrap break-words">{{ l.message }}</span>
    </div>
  </div>
</template>
