<script setup lang="ts">
// How fast Kwami answers, stage by stage — kwami.io's Metrics panel. Device-local.
const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const sum = computed(() => voice.summary.value)

const fmt = (ms: number | null) => (ms == null ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`)
const stages = computed(() => [
  { id: 'total', ...sum.value.total },
  { id: 'stt', ...sum.value.stt },
  { id: 'llm', ...sum.value.llm },
  { id: 'tts', ...sum.value.tts }
])
/** Bars are scaled to the slowest total in the list. */
const maxTotal = computed(() => Math.max(1, ...voice.timings.value.map((x) => x.totalMs ?? 0)))
const recent = computed(() => voice.timings.value.slice(0, 10))
</script>

<template>
  <KwamiSection id="metrics" icon="i-lucide-gauge" :title="t('kwami.metrics.title')" :description="t('kwami.metrics.desc')">
    <template #actions>
      <UButton
        v-if="voice.timings.value.length"
        icon="i-lucide-trash-2"
        color="neutral"
        variant="outline"
        size="3xs"
        square
        :aria-label="t('kwami.metrics.clear')"
        :title="t('kwami.metrics.clear')"
        @click="voice.clearMetrics()"
      />
    </template>
    <p v-if="!sum.turns" class="text-[11px] text-dimmed">{{ t('kwami.metrics.empty') }}</p>
    <div v-else class="flex flex-col gap-3">
      <div class="grid grid-cols-2 gap-1.5">
        <div v-for="s in stages" :key="s.id" class="rounded-lg bg-elevated/60 p-2">
          <span class="block text-[10px] text-dimmed">{{ t(`kwami.metrics.stages.${s.id}`) }}</span>
          <span class="block font-mono text-sm text-highlighted">{{ fmt(s.median) }}</span>
          <span class="block font-mono text-[10px] text-dimmed">p90 {{ fmt(s.p90) }}</span>
        </div>
      </div>
      <p class="text-[10px] text-dimmed">{{ t('kwami.metrics.session', { turns: sum.turns, seconds: sum.spokenSec }) }}</p>
      <ul class="flex flex-col gap-1" :aria-label="t('kwami.metrics.recent')">
        <li v-for="x in recent" :key="x.id" class="flex items-center gap-2 text-[10px]">
          <span class="h-1.5 flex-1 overflow-hidden rounded-full bg-elevated">
            <span class="block h-full rounded-full bg-primary" :style="{ width: `${Math.round(((x.totalMs ?? 0) / maxTotal) * 100)}%` }" />
          </span>
          <span class="w-14 shrink-0 text-right font-mono text-muted">{{ fmt(x.totalMs) }}</span>
        </li>
      </ul>
    </div>
  </KwamiSection>
</template>
