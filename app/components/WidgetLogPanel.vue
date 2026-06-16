<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { WidgetLogEntry } from '~/utils/widgetDb'

const props = defineProps<{ entries: WidgetLogEntry[] }>()
const emit = defineEmits<{ clear: [] }>()

// Optional level filter — null shows everything.
const filter = ref<'error' | 'warn' | null>(null)

const shown = computed(() =>
  filter.value ? props.entries.filter((e) => e.level === filter.value) : props.entries
)

const errorCount = computed(() => props.entries.filter((e) => e.level === 'error').length)
const warnCount = computed(() => props.entries.filter((e) => e.level === 'warn').length)

const scroller = ref<HTMLElement | null>(null)

// Keep the newest entry in view as logs stream in.
watch(
  () => props.entries.length,
  () => nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
)

function levelClass(level: WidgetLogEntry['level']): string {
  if (level === 'error') return 'text-error'
  if (level === 'warn') return 'text-warning'
  return 'text-muted'
}

function shortTime(ts: number): string {
  return new Date(ts).toLocaleTimeString()
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col text-sm">
    <!-- Toolbar -->
    <div class="flex shrink-0 items-center gap-1 border-b border-default/70 px-2 py-1">
      <UButton
        size="xs"
        :variant="filter === null ? 'soft' : 'ghost'"
        :color="filter === null ? 'primary' : 'neutral'"
        :label="`All ${entries.length}`"
        @click="filter = null"
      />
      <UButton
        size="xs"
        :variant="filter === 'error' ? 'soft' : 'ghost'"
        :color="filter === 'error' ? 'error' : 'neutral'"
        :label="`Errors ${errorCount}`"
        @click="filter = 'error'"
      />
      <UButton
        size="xs"
        :variant="filter === 'warn' ? 'soft' : 'ghost'"
        :color="filter === 'warn' ? 'warning' : 'neutral'"
        :label="`Warnings ${warnCount}`"
        @click="filter = 'warn'"
      />
      <UButton
        class="ml-auto"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-trash-2"
        :disabled="!entries.length"
        aria-label="Clear logs"
        @click="emit('clear')"
      />
    </div>

    <!-- Log lines -->
    <div ref="scroller" class="min-h-0 flex-1 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
      <p v-if="!shown.length" class="text-dimmed">No logs yet.</p>
      <div
        v-for="(e, i) in shown"
        :key="i"
        class="flex gap-2 border-b border-default/30 py-0.5 last:border-0"
      >
        <span class="shrink-0 text-dimmed tabular-nums">{{ shortTime(e.time) }}</span>
        <pre class="min-w-0 flex-1 whitespace-pre-wrap break-words" :class="levelClass(e.level)">{{ e.message }}</pre>
      </div>
    </div>
  </div>
</template>
