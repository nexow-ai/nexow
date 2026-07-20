<script setup lang="ts">
// One output "station" in the cockpit's output rail — where a bot's signals go.
// Inbox + Widgets are live (they light up and pulse when a bot routes a signal to
// them); Telegram / Webhook / Database are shown as the roadmap: dimmed, a "Soon"
// badge, never pulsing — honest about what actually runs today.
defineProps<{
  icon: string
  label: string
  live: boolean
  /** Briefly true when a bot just delivered here (live outputs only). */
  pulsing?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="flex items-center gap-2" :class="live ? '' : 'opacity-55'">
    <span
      class="station flex size-8 shrink-0 items-center justify-center rounded-xl border transition-all duration-200"
      :class="[live ? 'is-live' : 'is-soon', pulsing ? 'is-pulsing' : '']"
    >
      <UIcon :name="icon" class="size-4" />
    </span>
    <div class="flex min-w-0 flex-col leading-tight">
      <span class="truncate text-[11px] font-medium" :class="live ? 'text-highlighted' : 'text-muted'">{{ label }}</span>
      <span v-if="!live" class="text-[9px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.comingSoon') }}</span>
    </div>
  </div>
</template>

<style scoped>
.station.is-live {
  color: var(--ui-primary);
  border-color: color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
}
.station.is-soon {
  color: var(--ui-text-dimmed);
  border-color: var(--ui-border);
  border-style: dashed;
}
/* A quick flash when a signal lands here. */
.station.is-pulsing {
  box-shadow:
    0 0 0 3px color-mix(in oklch, var(--ui-primary) 35%, transparent),
    0 0 18px 0 color-mix(in oklch, var(--ui-primary) 55%, transparent);
  transform: scale(1.08);
}
@media (prefers-reduced-motion: reduce) {
  .station { transition: none; }
}
</style>
