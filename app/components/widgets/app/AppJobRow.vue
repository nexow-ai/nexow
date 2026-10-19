<script setup lang="ts">
// One scheduled job: its name and cadence from the manifest, its health from the
// deployment row (when deployed), and "Run now". The enabled switch is READ-ONLY on
// purpose — the server pauses and resumes the whole deployment, never one job, so a
// per-job toggle would promise something that cannot happen.
import type { AppJobRow } from '~/widgets/apps/api'
import type { RunJobResponse } from '~/widgets/apps/api'

const props = defineProps<{
  name: string
  schedule: string
  job: AppJobRow | null
  /** This job's Run-now request is in flight. */
  running: boolean
  /** Nothing may run while another action is in flight, or before a deploy. */
  disabled?: boolean
  /** The last Run-now outcome for this job. */
  result?: RunJobResponse | null
  resuming?: boolean
}>()

const emit = defineEmits<{ run: []; resume: [] }>()

const { t } = useI18n({ useScope: 'global' })

const resultColor = computed(() => {
  if (!props.result) return 'neutral'
  return props.result.ok && props.result.status === 'ok' ? 'success' : 'error'
})
</script>

<template>
  <div class="app-job-row flex flex-col gap-1 rounded-md border border-default px-2 py-1.5" :data-job="name">
    <div class="flex items-center gap-2">
      <UIcon name="i-lucide-clock" class="size-3.5 shrink-0 text-muted" />
      <span class="min-w-0 truncate font-mono text-xs text-highlighted">{{ name }}</span>
      <UBadge size="sm" variant="subtle" color="neutral" :label="t('widget.app.jobs.schedule', { schedule })" />
      <div class="ml-auto flex items-center gap-2">
        <USwitch
          :model-value="job ? job.enabled : false"
          disabled
          size="xs"
          :aria-label="t('widget.app.jobs.enabled')"
        />
        <UButton
          size="xs"
          color="primary"
          variant="soft"
          icon="i-lucide-play"
          :label="t('widget.app.jobs.runNow')"
          :loading="running"
          :disabled="disabled || !job"
          @click="emit('run')"
        />
      </div>
    </div>
    <WidgetsAppJobHealthLine v-if="job" :job="job" :resuming="resuming" @resume="emit('resume')" />
    <p v-if="result" class="flex items-center gap-1.5 text-[11px] text-dimmed">
      <UBadge size="sm" variant="subtle" :color="resultColor" :label="result.status ?? (result.ok ? 'ok' : 'error')" />
      <span v-if="typeof result.durationMs === 'number'">{{ t('widget.app.runs.duration', { ms: result.durationMs }) }}</span>
      <span v-if="result.error" class="truncate font-mono" :title="result.error">{{ result.error }}</span>
    </p>
  </div>
</template>
