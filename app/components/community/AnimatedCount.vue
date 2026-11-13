<script setup lang="ts">
// A counter that ROLLS to its new value: the old number slides out and the new one
// slides in from below when it grows, from above when it shrinks. Live counts tick
// constantly in the community surfaces — a jump cut reads as a glitch, a roll reads
// as "someone just did that".
import { compactCount } from '~/marketplace/cardStats'

const props = withDefaults(defineProps<{
  value: number
  /** 1.2k / 15k style; off shows the exact integer. */
  compact?: boolean
}>(), { compact: true })

const direction = ref<'up' | 'down'>('up')
watch(() => props.value, (next, prev) => {
  direction.value = next >= (prev ?? 0) ? 'up' : 'down'
})

const label = computed(() => (props.compact ? compactCount(props.value) : String(props.value)))
</script>

<template>
  <span class="animated-count relative inline-flex overflow-hidden tabular-nums" :class="`is-${direction}`">
    <Transition name="count-roll" mode="out-in">
      <span :key="label" class="inline-block">{{ label }}</span>
    </Transition>
  </span>
</template>

<style scoped>
.count-roll-enter-active,
.count-roll-leave-active {
  transition:
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 180ms ease;
}

.is-up .count-roll-enter-from {
  transform: translateY(70%);
  opacity: 0;
}

.is-up .count-roll-leave-to {
  transform: translateY(-70%);
  opacity: 0;
}

.is-down .count-roll-enter-from {
  transform: translateY(-70%);
  opacity: 0;
}

.is-down .count-roll-leave-to {
  transform: translateY(70%);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .count-roll-enter-active,
  .count-roll-leave-active {
    transition: opacity 80ms linear;
  }

  .is-up .count-roll-enter-from,
  .is-up .count-roll-leave-to,
  .is-down .count-roll-enter-from,
  .is-down .count-roll-leave-to {
    transform: none;
  }
}
</style>
