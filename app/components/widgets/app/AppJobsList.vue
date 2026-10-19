<script setup lang="ts">
// The manifest's jobs, each paired with its deployment row (absent before the first
// deploy). The manifest is the list; the rows are the facts about it.
import type { AppJobRow, RunJobResponse } from '~/widgets/apps/api'
import type { JobSpec } from '~/widgets/apps/manifest'

const props = defineProps<{
  specs: Record<string, JobSpec>
  rows: AppJobRow[]
  busy: string | null
  disabled?: boolean
  results: Record<string, RunJobResponse | null>
}>()

const emit = defineEmits<{ run: [name: string]; resume: [] }>()

const { t } = useI18n({ useScope: 'global' })

const items = computed(() =>
  Object.entries(props.specs).map(([name, spec]) => ({
    name,
    schedule: spec.schedule,
    row: props.rows.find((r) => r.name === name) ?? null
  }))
)
</script>

<template>
  <section class="flex flex-col gap-1.5">
    <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('widget.app.jobs.title') }}</h3>
    <p v-if="!items.length" class="text-[11px] text-muted">{{ t('widget.app.jobs.empty') }}</p>
    <template v-else>
      <WidgetsAppJobRow
        v-for="item in items"
        :key="item.name"
        :name="item.name"
        :schedule="item.schedule"
        :job="item.row"
        :running="busy === `job:${item.name}`"
        :disabled="disabled || (!!busy && busy !== `job:${item.name}`)"
        :result="results[item.name] ?? null"
        :resuming="busy === 'pause'"
        @run="emit('run', item.name)"
        @resume="emit('resume')"
      />
      <p class="text-[10px] text-dimmed">{{ t('widget.app.jobs.perJobHint') }}</p>
    </template>
  </section>
</template>
