<script setup lang="ts">
// Funny one-liners for the empty "code hasn't started streaming" slot.
// Picks at random on mount and rotates while the wait stretches on.
//
// Quotes crossfade inside a width-animating shell so the centered idle row
// (cube + quote) eases between lengths instead of the cube jumping.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const ROTATE_MS = 4_000

const { tm, rt } = useI18n({ useScope: 'global' })
const quote = ref('')
const widthPx = ref(0)
const animateWidth = ref(false)
const measureEl = ref<HTMLElement | null>(null)

function quotes(): string[] {
  // vue-i18n's `tm` return type collapses to `never` for array message leaves.
  const raw = tm('widget.stream.waitingQuotes') as unknown
  if (!Array.isArray(raw) || raw.length === 0) return []
  return (raw as unknown[]).map((entry) => (
    typeof entry === 'string' ? entry : rt(entry as never)
  ))
}

function syncWidth(): void {
  const measured = measureEl.value?.offsetWidth ?? 0
  if (measured > 0) widthPx.value = measured
}

async function pick(): Promise<void> {
  const list = quotes()
  if (!list.length) {
    quote.value = ''
    widthPx.value = 0
    return
  }
  if (list.length === 1) {
    quote.value = list[0]!
  } else {
    let next = list[Math.floor(Math.random() * list.length)]!
    while (next === quote.value) {
      next = list[Math.floor(Math.random() * list.length)]!
    }
    quote.value = next
  }
  await nextTick()
  syncWidth()
}

let timer: ReturnType<typeof setInterval> | null = null

onMounted(async () => {
  await pick()
  // Land at the first measured width with no transition, then ease later swaps.
  requestAnimationFrame(() => {
    animateWidth.value = true
  })
  timer = setInterval(() => {
    void pick()
  }, ROTATE_MS)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <span
    class="stream-quote-shell"
    :class="{ 'stream-quote-shell--animate': animateWidth }"
    :style="widthPx ? { width: `${widthPx}px` } : undefined"
  >
    <!-- Off-screen probe: keeps the shell width honest while quotes crossfade. -->
    <span ref="measureEl" class="stream-quote-measure" aria-hidden="true">{{ quote }}</span>
    <Transition name="stream-quote">
      <span v-if="quote" :key="quote" class="stream-quote">{{ quote }}</span>
    </Transition>
  </span>
</template>

<style scoped>
.stream-quote-shell {
  position: relative;
  display: inline-block;
  vertical-align: middle;
  min-height: 1.2em;
  overflow: hidden;
  white-space: nowrap;
}

.stream-quote-shell--animate {
  transition: width 0.32s cubic-bezier(0.22, 1, 0.36, 1);
}

.stream-quote-measure {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
  white-space: nowrap;
}

.stream-quote {
  display: inline-block;
  white-space: nowrap;
}

.stream-quote-enter-active,
.stream-quote-leave-active {
  transition:
    opacity 0.28s ease,
    transform 0.28s ease,
    filter 0.28s ease;
}

.stream-quote-leave-active {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
}

.stream-quote-enter-from {
  opacity: 0;
  transform: translateY(6px);
  filter: blur(2px);
}

.stream-quote-leave-to {
  opacity: 0;
  transform: translateY(-6px);
  filter: blur(2px);
}

@media (prefers-reduced-motion: reduce) {
  .stream-quote-shell--animate {
    transition: none;
  }

  .stream-quote-enter-active,
  .stream-quote-leave-active {
    transition: none;
  }

  .stream-quote-enter-from,
  .stream-quote-leave-to {
    transform: none;
    filter: none;
  }
}
</style>
