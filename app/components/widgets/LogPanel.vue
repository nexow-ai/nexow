<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { WidgetLogEntry } from '~/widgets/db'

const props = defineProps<{ entries: WidgetLogEntry[] }>()
const emit = defineEmits<{ clear: [] }>()

const { t } = useI18n()

// Optional level filter — null shows everything.
const filter = ref<'error' | 'warn' | null>(null)
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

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

function formatLine(e: WidgetLogEntry): string {
  return `${shortTime(e.time)} [${e.level}] ${e.message}`
}

async function copyShown() {
  if (!import.meta.client || !shown.value.length) return
  try {
    await navigator.clipboard.writeText(shown.value.map(formatLine).join('\n'))
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = false }, 1600)
  } catch {
    /* clipboard unavailable — lines stay selectable on screen */
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col text-sm">
    <!-- Toolbar -->
    <div class="flex shrink-0 items-center gap-1 border-b border-default/70 px-2 py-1">
      <!-- Level filter — null shows everything; `error`/`warn` narrow the list. -->
      <UiSegmentedControl
        size="xs"
        :model-value="filter"
        :items="[
          { value: null, label: t('widget.logs.all', { count: entries.length }), icon: 'i-lucide-list' },
          { value: 'error', label: t('widget.logs.errors', { count: errorCount }), icon: 'i-lucide-circle-x', color: 'error' },
          { value: 'warn', label: t('widget.logs.warnings', { count: warnCount }), icon: 'i-lucide-triangle-alert', color: 'warning' },
        ]"
        @update:model-value="filter = $event as 'error' | 'warn' | null"
      />
      <div class="ml-auto flex items-center gap-0.5">
        <!-- Host-supplied extras (the Terminal-mode toggle). Empty on the Wires
             surface, which reuses this panel with no widget behind it. -->
        <slot name="toolbar" />
        <UButton
          size="xs"
          :color="copied ? 'success' : 'neutral'"
          variant="ghost"
          :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
          :disabled="!shown.length"
          :aria-label="t('widget.logs.copy')"
          @click="copyShown()"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-trash-2"
          :disabled="!entries.length"
          :aria-label="t('widget.logs.clear')"
          @click="emit('clear')"
        />
      </div>
    </div>

    <!-- Log lines -->
    <div ref="scroller" class="min-h-0 flex-1 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
      <p v-if="!shown.length" class="text-dimmed">{{ t('widget.logs.empty') }}</p>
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
