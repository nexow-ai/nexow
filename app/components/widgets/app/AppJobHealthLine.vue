<script setup lang="ts">
// One honest line about a job's condition — BotHealthLine's template logic over the same
// view-model (botHealth), with the app's own i18n keys. A healthy job renders a quiet
// "next run in 4m"; a job the executor paused gets a Resume (which resumes the whole
// deployment — jobs pause and resume together, see AppJobRow).
import { botHealth, MAX_CONSECUTIVE_FAILURES, type HealthInput } from '~/widgets/apps/health'
import { formatCountdown } from '~/utils/relativeTime'

const props = withDefaults(defineProps<{
  job: HealthInput
  resuming?: boolean
  attentionOnly?: boolean
}>(), { resuming: false, attentionOnly: false })

const emit = defineEmits<{ resume: [] }>()

const { t } = useI18n({ useScope: 'global' })
const now = useNowTick()

const health = computed(() => botHealth(props.job, now.value))
const countdown = computed(() => formatCountdown(health.value.nextRunMs, t('widget.app.health.due')))

const alarming = computed(() => health.value.needsAttention || health.value.state === 'running')

const tone = computed(() => {
  switch (health.value.state) {
    case 'autoPaused': return { icon: 'i-lucide-pause-circle', class: 'text-error', box: 'border-error/40 bg-error/5' }
    case 'retrying': return { icon: 'i-lucide-refresh-cw', class: 'text-warning', box: 'border-warning/40 bg-warning/5' }
    case 'stalled': return { icon: 'i-lucide-clock-alert', class: 'text-warning', box: 'border-warning/40 bg-warning/5' }
    case 'running': return { icon: 'i-lucide-loader-circle', class: 'text-primary', box: 'border-primary/40 bg-primary/5' }
    default: return { icon: 'i-lucide-clock', class: 'text-muted', box: '' }
  }
})

const headline = computed(() => {
  const h = health.value
  switch (h.state) {
    case 'running': return t('widget.app.health.running')
    case 'autoPaused': return t('widget.app.health.autoPaused', { n: h.failures })
    case 'retrying': return t('widget.app.health.retrying', { n: h.failures, next: countdown.value })
    case 'stalled': return t('widget.app.health.stalled')
    case 'pending': return t('widget.app.health.firstRun', { next: countdown.value })
    case 'ok': return t('widget.app.health.nextRun', { next: countdown.value })
    default: return ''
  }
})

const streakNote = computed(() =>
  health.value.state === 'retrying' && health.value.failuresLeft !== null
    ? t('widget.app.health.pausesIn', { n: health.value.failuresLeft, max: MAX_CONSECUTIVE_FAILURES })
    : ''
)
</script>

<template>
  <div v-if="alarming" class="app-health flex flex-col gap-1 rounded border px-1.5 py-1 text-[11px]" :class="tone.box" :data-state="health.state">
    <div class="flex items-center gap-1.5">
      <UIcon
        :name="tone.icon"
        class="size-3 shrink-0"
        :class="[tone.class, health.state === 'running' && 'animate-spin']"
      />
      <span class="min-w-0 flex-1 truncate" :class="tone.class">{{ headline }}</span>
      <UButton
        v-if="health.state === 'autoPaused'"
        :label="t('widget.app.health.resume')"
        icon="i-lucide-play"
        color="primary"
        variant="soft"
        size="xs"
        :loading="resuming"
        @click="emit('resume')"
      />
    </div>
    <p v-if="streakNote" class="pl-4.5 text-dimmed">{{ streakNote }}</p>
    <p v-if="health.error" class="pl-4.5 truncate font-mono text-dimmed" :title="health.error">{{ health.error }}</p>
  </div>

  <p v-else-if="!attentionOnly && headline" class="app-health flex items-center gap-1.5 text-[11px] text-dimmed" :data-state="health.state">
    <UIcon :name="tone.icon" class="size-3 shrink-0" />
    <span class="truncate">{{ headline }}</span>
  </p>
</template>
