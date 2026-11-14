<script setup lang="ts">
// The NXW coin: a minted disc in the token's green, with a rim and a struck "N" on the
// face and "NXW" on the back. It sways while the DAO tab is on screen, and spins
// hard once each time `spin` changes (a mint landing). CSS 3D only; still under
// prefers-reduced-motion. Decorative: callers carry the label.
const props = withDefaults(defineProps<{ size?: number; spin?: number; still?: boolean }>(), { size: 44, spin: 0, still: false })

const spinning = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null
watch(() => props.spin, (n, old) => {
  if (!n || n === old) return
  spinning.value = false
  // Restart the animation even if a spin is already running.
  requestAnimationFrame(() => {
    spinning.value = true
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { spinning.value = false }, 1300)
  })
})
onBeforeUnmount(() => { if (timer) clearTimeout(timer) })
</script>

<template>
  <span
    class="dao-coin3d relative inline-block shrink-0"
    :class="{ 'dao-coin3d--spin': spinning, 'dao-coin3d--still': still }"
    :style="{ '--coin': `${size}px` }"
    aria-hidden="true"
  >
    <span class="dao-coin3d__body absolute inset-0">
      <span class="dao-coin3d__face dao-coin3d__face--front absolute inset-0 flex items-center justify-center rounded-full">
        <svg viewBox="0 0 24 24" class="dao-coin3d__mark" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 18V6l10 12V6" />
        </svg>
      </span>
      <span class="dao-coin3d__face dao-coin3d__face--back absolute inset-0 flex items-center justify-center rounded-full">
        <span class="dao-coin3d__word font-black tracking-tight">NXW</span>
      </span>
    </span>
    <span class="dao-coin3d__shine pointer-events-none absolute inset-0 rounded-full" />
  </span>
</template>

<style scoped>
.dao-coin3d {
  width: var(--coin);
  height: var(--coin);
  perspective: calc(var(--coin) * 6);
}

.dao-coin3d__body {
  transform-style: preserve-3d;
  animation: dao-coin-sway 5.5s ease-in-out infinite;
  animation-play-state: paused;
}

/* Only while the DAO tab is on screen (DaoTab sets .dao-visible). */
:global(.dao-visible) .dao-coin3d__body {
  animation-play-state: running;
}

.dao-coin3d--still .dao-coin3d__body {
  animation: none;
}

.dao-coin3d--spin .dao-coin3d__body {
  animation: dao-coin-spin 1.2s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-play-state: running;
}

.dao-coin3d__face {
  backface-visibility: hidden;
  color: #053a1d;
  background:
    radial-gradient(circle at 32% 28%, color-mix(in oklch, white 60%, var(--dao-c-seq-2)) 0%, var(--dao-c-seq-2) 40%, var(--dao-c-seq-3) 100%);
  box-shadow:
    inset 0 0 0 calc(var(--coin) * 0.06) color-mix(in oklch, white 30%, var(--dao-c-seq-2)),
    inset 0 0 0 calc(var(--coin) * 0.09) color-mix(in oklch, black 12%, var(--dao-c-seq-3)),
    inset 0 calc(var(--coin) * -0.08) calc(var(--coin) * 0.14) color-mix(in oklch, black 22%, transparent),
    0 calc(var(--coin) * 0.12) calc(var(--coin) * 0.3) calc(var(--coin) * -0.12) var(--dao-c-accent);
}

.dao-coin3d__face--back {
  transform: rotateY(180deg);
}

.dao-coin3d__mark {
  width: 46%;
  height: 46%;
  filter: drop-shadow(0 1px 0 color-mix(in oklch, white 45%, transparent));
}

.dao-coin3d__word {
  font-size: calc(var(--coin) * 0.24);
}

.dao-coin3d__shine {
  background: linear-gradient(115deg, transparent 30%, color-mix(in oklch, white 50%, transparent) 46%, transparent 60%);
  background-size: 250% 100%;
  mix-blend-mode: soft-light;
  animation: dao-coin-shine 5.5s ease-in-out infinite;
  animation-play-state: paused;
}

:global(.dao-visible) .dao-coin3d__shine {
  animation-play-state: running;
}

@keyframes dao-coin-sway {
  0%, 100% { transform: rotateY(-18deg) rotateX(6deg); }
  50% { transform: rotateY(18deg) rotateX(-4deg); }
}

@keyframes dao-coin-spin {
  0% { transform: rotateY(0) scale(1); }
  40% { transform: rotateY(540deg) scale(1.18); }
  100% { transform: rotateY(1080deg) scale(1); }
}

@keyframes dao-coin-shine {
  0%, 100% { background-position: 120% 0; }
  50% { background-position: -20% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .dao-coin3d__body,
  .dao-coin3d--spin .dao-coin3d__body,
  .dao-coin3d__shine { animation: none; }
}
</style>
