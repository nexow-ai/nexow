<script setup lang="ts">
// Multi-frame ASCII that fills the Code tab while the first build has nothing to
// show yet — beats a lone "// Generating…" comment. Frames cycle in place; the
// waiting quote underneath rotates on its own schedule.
import { onBeforeUnmount, onMounted, ref } from 'vue'

const FRAME_MS = 280

function art(bar: string, status: string): string {
  return [
    '      .·´¯`·.·´¯`·.',
    '   .·´             `·.',
    '  /   ◈  N E X O W   \\',
    ` |   ${bar}   |`,
    `  \\   ${status.padEnd(14)}/`,
    '   `·.             .·´',
    '      `·.¸.·´¯`·.¸.·´'
  ].join('\n')
}

// A little forge that fills a progress bar — kept in a monospace pane so it reads
// like source, not a sticker overlay.
const FRAMES = [
  art('░░░░░░░░░░░░░', 'forging…'),
  art('▒░░░░░░░░░░░░', 'forging…'),
  art('▓▒░░░░░░░░░░░', 'forging…'),
  art('█▓▒░░░░░░░░░░', 'forging…'),
  art('███▓▒░░░░░░░░', 'forging…'),
  art('█████▓▒░░░░░░', 'forging…'),
  art('███████▓▒░░░░', 'forging…'),
  art('█████████▓▒░░', 'forging…'),
  art('███████████▓▒', 'almost…'),
  art('█████████████', 'first line…')
]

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
  <div class="stream-ascii" data-testid="waiting-ascii" role="status" aria-live="polite">
    <pre class="stream-ascii__art" aria-hidden="true">{{ FRAMES[frame] }}</pre>
    <p class="stream-ascii__quote">
      <CodeStreamWaitingCube :size="12" />
      <CodeStreamWaitingQuote />
    </p>
  </div>
</template>

<style scoped>
.stream-ascii {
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

.stream-ascii__art {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  line-height: 1.35;
  letter-spacing: 0.02em;
  white-space: pre;
  color: color-mix(in oklch, var(--ui-primary) 72%, var(--ui-text-muted));
  text-shadow: 0 0 18px color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

.stream-ascii__quote {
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
