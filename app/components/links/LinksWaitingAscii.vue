<script setup lang="ts">
// Multi-frame ASCII that fills the Wires editor while codegen has nothing to
// stream yet — beats a lone "// Generating…" comment. A pulse travels the
// link between two widgets; frames cycle in place under prefers-reduced-motion.
import { onBeforeUnmount, onMounted, ref } from 'vue'

const FRAME_MS = 220
const WIRE_LEN = 17

function art(pulseAt: number, status: string): string {
  const cells = Array.from({ length: WIRE_LEN }, (_, i) => (i === pulseAt ? '●' : '─'))
  const wire = cells.join('')
  return [
    '  ┌────┐                   ┌────┐',
    '  │ ◈  │                   │ ◈  │',
    `  └──┬─┘ ${wire} └─┬──┘`,
    `       ${status.padEnd(WIRE_LEN + 2)}`
  ].join('\n')
}

const STATUSES = [
  'soldering…',
  'routing…',
  'linking…',
  'bridging…',
  'almost…',
  'first emit…'
]

const FRAMES = Array.from({ length: WIRE_LEN }, (_, i) =>
  art(i, STATUSES[Math.min(STATUSES.length - 1, Math.floor((i / WIRE_LEN) * STATUSES.length))]!)
)

const frame = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (reduced) return
  timer = setInterval(() => {
    frame.value = (frame.value + 1) % FRAMES.length
  }, FRAME_MS)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="links-ascii" data-testid="waiting-ascii" role="status" aria-live="polite">
    <pre class="links-ascii__art" aria-hidden="true">{{ FRAMES[frame] }}</pre>
    <p class="links-ascii__quote">
      <CodeStreamWaitingCube :size="12" />
      <CodeStreamWaitingQuote />
    </p>
  </div>
</template>

<style scoped>
.links-ascii {
  display: flex;
  height: 100%;
  min-height: 12rem;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.85rem;
  padding: 1.25rem 1rem;
  color: var(--ui-text-dimmed);
}

.links-ascii__art {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  line-height: 1.35;
  letter-spacing: 0.02em;
  white-space: pre;
  color: color-mix(in oklch, var(--ui-primary) 72%, var(--ui-text-muted));
  text-shadow: 0 0 18px color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

.links-ascii__quote {
  display: inline-flex;
  max-width: 22rem;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--ui-text-dimmed);
}
</style>
