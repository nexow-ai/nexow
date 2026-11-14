<script setup lang="ts">
// A one-shot burst of sparks — the moment a vote lands or a member joins. Bump
// `trigger` to fire it; it draws for ~0.9 s and then removes itself, so nothing keeps
// animating afterwards. Skipped entirely under prefers-reduced-motion.
const props = withDefaults(defineProps<{ trigger: number; count?: number }>(), { count: 14 })

const bursts = ref<number[]>([])
const reduced = import.meta.client && typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

watch(() => props.trigger, (n, prev) => {
  if (reduced || !n || n === prev) return
  bursts.value = [...bursts.value, n]
  setTimeout(() => { bursts.value = bursts.value.filter(b => b !== n) }, 950)
})

const TONES = ['var(--ui-primary)', 'oklch(0.72 0.16 70)', 'oklch(0.62 0.19 293)', 'oklch(0.65 0.15 163)', 'oklch(0.66 0.14 235)']
const sparks = computed(() => Array.from({ length: props.count }, (_, i) => {
  const angle = (i / props.count) * Math.PI * 2 + (i % 2 ? 0.2 : -0.1)
  const distance = 26 + (i % 3) * 12
  return {
    dx: `${Math.cos(angle) * distance}px`,
    dy: `${Math.sin(angle) * distance}px`,
    size: `${4 + (i % 3)}px`,
    color: TONES[i % TONES.length],
    delay: `${(i % 4) * 25}ms`
  }
}))
</script>

<template>
  <span class="dao-burst pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
    <span v-for="b in bursts" :key="b" class="relative block size-0">
      <span class="dao-burst__ring absolute rounded-full" />
      <span
        v-for="(s, i) in sparks"
        :key="i"
        class="dao-burst__spark absolute rounded-full"
        :style="{ '--dx': s.dx, '--dy': s.dy, width: s.size, height: s.size, background: s.color, animationDelay: s.delay }"
      />
    </span>
  </span>
</template>

<style scoped>
.dao-burst {
  z-index: 5;
}

.dao-burst__spark {
  left: 0;
  top: 0;
  translate: -50% -50%;
  animation: dao-spark 0.8s cubic-bezier(0.16, 1, 0.3, 1) both;
}

.dao-burst__ring {
  left: -18px;
  top: -18px;
  width: 36px;
  height: 36px;
  border: 2px solid var(--ui-primary);
  animation: dao-ring 0.7s ease-out both;
}

@keyframes dao-spark {
  0% { transform: translate(0, 0) scale(0.4); opacity: 1; }
  70% { opacity: 1; }
  100% { transform: translate(var(--dx), var(--dy)) scale(1); opacity: 0; }
}

@keyframes dao-ring {
  0% { transform: scale(0.3); opacity: 0.9; }
  100% { transform: scale(2.2); opacity: 0; }
}
</style>
