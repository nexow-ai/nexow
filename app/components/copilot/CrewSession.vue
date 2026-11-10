<script setup lang="ts">
// One sub-agent's full session, opened from the crew board: its task, the details
// (model, model calls, tools, tokens, spend, first response, duration), its whole
// timeline — rendered by the same CopilotEventItem as the main turn, widget builds
// streaming included — and its report. Read-only: a lane cannot be asked anything, so
// answer buttons and retries are off here (they would go to the MAIN conversation).
import type { CopilotCrewLane } from '~/copilot/copilotTypes'
import { mergeCopilotEventsForDisplay } from '~/copilot/copilotTypes'
import { formatCrewDuration, laneElapsedMs } from '~/crew/crewSummary'
import { isLaneSettled } from '~/crew/crewTypes'

const props = defineProps<{
  lane: CopilotCrewLane | null
  now: number
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n({ useScope: 'global' })

const open = computed({
  get: () => !!props.lane,
  set: (v: boolean) => {
    if (!v) emit('close')
  }
})

const nf = new Intl.NumberFormat()
const details = computed(() => {
  const lane = props.lane
  if (!lane) return []
  const u = lane.usage
  const rows: Array<{ label: string, value: string }> = [
    { label: t('copilot.crew.detail.status'), value: t(`copilot.crew.status.${lane.status}`) },
    { label: t('copilot.crew.detail.model'), value: lane.model ?? '—' },
    { label: t('copilot.crew.detail.rounds'), value: nf.format(lane.rounds ?? 0) },
    { label: t('copilot.crew.detail.tools'), value: nf.format(lane.toolCount ?? 0) },
    { label: t('copilot.crew.detail.duration'), value: lane.startedAt ? formatCrewDuration(laneElapsedMs(lane, props.now)) : '—' },
    {
      label: t('copilot.crew.detail.firstByte'),
      value: lane.firstByteAt && lane.startedAt ? formatCrewDuration(Math.max(0, lane.firstByteAt - lane.startedAt)) : '—'
    },
    { label: t('copilot.crew.detail.tokensInOut'), value: u ? `${nf.format(u.inputTokens)} / ${nf.format(u.outputTokens)}` : '—' },
    { label: t('copilot.crew.detail.cache'), value: u ? `${nf.format(u.cacheReadTokens)} / ${nf.format(u.cacheWriteTokens)}` : '—' }
  ]
  if (typeof lane.credits === 'number') rows.push({ label: t('copilot.crew.detail.credits'), value: nf.format(lane.credits) })
  return rows
})

const events = computed(() => mergeCopilotEventsForDisplay(props.lane?.events ?? []))
const live = computed(() => !!props.lane && !isLaneSettled(props.lane.status))
</script>

<template>
  <USlideover
    v-model:open="open"
    :title="lane ? `${lane.index + 1}. ${lane.title}` : ''"
    :description="lane ? t(`copilot.crew.status.${lane.status}`) : ''"
    :ui="{ content: 'max-w-xl', body: 'space-y-3' }"
  >
    <template #body>
      <template v-if="lane">
        <section>
          <h3 class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('copilot.crew.task') }}</h3>
          <p class="whitespace-pre-wrap break-words rounded-md border border-default bg-elevated/40 px-2 py-1.5 text-xs text-toned">{{ lane.task }}</p>
        </section>

        <section>
          <h3 class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('copilot.crew.details') }}</h3>
          <dl class="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <template v-for="row in details" :key="row.label">
              <dt class="text-muted">{{ row.label }}</dt>
              <dd class="truncate text-right font-mono text-toned">{{ row.value }}</dd>
            </template>
          </dl>
          <p v-if="lane.error" class="mt-1.5 rounded-md border border-error/40 bg-error/5 px-2 py-1 text-xs text-error">{{ lane.error }}</p>
        </section>

        <section>
          <h3 class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('copilot.crew.session') }}</h3>
          <p v-if="!events.length" class="text-xs text-muted">{{ t('copilot.crew.waitingLine') }}</p>
          <div v-else class="copilot-thread">
            <CopilotEventItem
              v-for="(ev, i) in events"
              :key="ev.id"
              :event="ev"
              :active="live && i === events.length - 1 && ev.type === 'text'"
              readonly
            />
          </div>
        </section>

        <section v-if="lane.report">
          <h3 class="mb-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('copilot.crew.report') }}</h3>
          <CopilotAnswer :text="lane.report" />
        </section>
      </template>
    </template>
  </USlideover>
</template>
