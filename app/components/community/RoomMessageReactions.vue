<script setup lang="ts">
// The reactions under a room message: one chip per emoji with its count, the viewer's own
// highlighted. Tapping a chip adds or takes back the viewer's reaction (0209 caps a person at
// three emoji per message — the server says so if they try a fourth).
const props = defineProps<{
  counts: Record<string, number>
  /** Emoji the viewer has reacted with. */
  mine: string[]
  /** Muted (or signed out): show, don't react. */
  readonly?: boolean
}>()
const emit = defineEmits<{ toggle: [emoji: string] }>()

const { t } = useI18n({ useScope: 'global' })
const chips = computed(() => Object.entries(props.counts)
  .filter(([, n]) => n > 0)
  .sort((a, b) => b[1] - a[1])
  .map(([emoji, count]) => ({ emoji, count, mine: props.mine.includes(emoji) })))
</script>

<template>
  <div v-if="chips.length" class="mt-0.5 flex flex-wrap gap-1" data-testid="room-reactions">
    <button
      v-for="chip in chips"
      :key="chip.emoji"
      type="button"
      class="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-4 ring-1 transition"
      :class="chip.mine ? 'bg-primary/15 text-highlighted ring-primary/50' : 'bg-elevated/60 text-muted ring-default hover:ring-primary/40'"
      :aria-pressed="chip.mine"
      :aria-label="t('community.chat.react.chip', { emoji: chip.emoji, n: chip.count })"
      :disabled="readonly"
      @click="emit('toggle', chip.emoji)"
    >
      <span>{{ chip.emoji }}</span>
      <span class="tabular-nums">{{ chip.count }}</span>
    </button>
  </div>
</template>
