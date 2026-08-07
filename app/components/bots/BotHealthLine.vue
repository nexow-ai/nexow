<script setup lang="ts">
// One honest line about a bot's condition, and — when there is one — the single
// action that fixes it.
//
// A scheduled bot fails where nobody is watching: the tab is closed, that's the
// whole point. Before this, the only trace of a bot that had been failing for two
// days was a red "error" badge identical to the one it wore after a single blip,
// and a bot the executor had paused looked exactly like one the user had paused
// themselves. So the states a user must be able to tell apart get their own words:
//
//   retrying    — failing, still trying, and WHEN the next try is (backoff means
//                 it is not "every 15m" any more, and saying otherwise is a lie)
//   autoPaused  — stopped by the executor, with a Resume that clears the streak
//   stalled     — enabled, overdue, and nothing has come for it: the scheduler is
//                 behind. Not the user's fault, and it says so
//   running     — a run is in flight right now
//
// A healthy bot renders a quiet "next run in 4m" and nothing else; a bot the user
// paused renders nothing at all (the switch already says that).
import { botHealth, MAX_CONSECUTIVE_FAILURES, type HealthInput } from '~/bots/health'
import { formatCountdown } from '~/utils/relativeTime'

const props = withDefaults(defineProps<{
  bot: HealthInput
  /** The Resume request is in flight (parent owns the write). */
  resuming?: boolean
  /** Hide the quiet "next run in …" line and show only attention states. */
  attentionOnly?: boolean
}>(), { resuming: false, attentionOnly: false })

const emit = defineEmits<{ resume: [] }>()

const { t } = useI18n({ useScope: 'global' })
const now = useNowTick()

const health = computed(() => botHealth(props.bot, now.value))
const countdown = computed(() => formatCountdown(health.value.nextRunMs, t('bots.health.due')))

/** Attention states get a bordered strip; the healthy state is one dim line. */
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
    case 'running': return t('bots.health.running')
    case 'autoPaused': return t('bots.health.autoPaused', { n: h.failures })
    case 'retrying': return t('bots.health.retrying', { n: h.failures, next: countdown.value })
    case 'stalled': return t('bots.health.stalled')
    case 'pending': return t('bots.health.firstRun', { next: countdown.value })
    case 'ok': return t('bots.health.nextRun', { next: countdown.value })
    default: return ''
  }
})

/** The second line: how many tries are left before the executor gives up. Shown
 *  only while retrying — once paused, the count is history. */
const streakNote = computed(() =>
  health.value.state === 'retrying' && health.value.failuresLeft !== null
    ? t('bots.health.pausesIn', { n: health.value.failuresLeft, max: MAX_CONSECUTIVE_FAILURES })
    : ''
)
</script>

<template>
  <div v-if="alarming" class="flex flex-col gap-1 rounded border px-1.5 py-1 text-[11px]" :class="tone.box">
    <div class="flex items-center gap-1.5">
      <UIcon
        :name="tone.icon"
        class="size-3 shrink-0"
        :class="[tone.class, health.state === 'running' && 'animate-spin']"
      />
      <span class="min-w-0 flex-1 truncate" :class="tone.class">{{ headline }}</span>
      <UButton
        v-if="health.state === 'autoPaused'"
        :label="t('bots.health.resume')"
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

  <p v-else-if="!attentionOnly && headline" class="flex items-center gap-1.5 text-[11px] text-dimmed">
    <UIcon :name="tone.icon" class="size-3 shrink-0" />
    <span class="truncate">{{ headline }}</span>
  </p>
</template>
