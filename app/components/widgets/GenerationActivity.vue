<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { venueFromDocPath } from '~/codegen/activity'

// The live "what it's doing" feed shown while a widget generates — thinking
// (summarized), reading a venue reference, writing, repairing — plus the streaming
// code. Replaces the old blank "// Generating…" pause that made the creator feel
// frozen. Reads the shared per-widget generation state so it keeps rendering even if
// the prompt panel remounts mid-run.
const props = withDefaults(
  defineProps<{
    widgetId: string
    /** Hide the streaming code block — used inside the chat bubble, where the built
     *  code lands as a version rather than a live preview. */
    hideCode?: boolean
  }>(),
  { hideCode: false }
)
const { t } = useI18n({ useScope: 'global' })

const { phase, thinking, docReads, searches, streamedCode } = useWidgetGeneration(props.widgetId)

const latestVenue = computed(() => {
  const active = [...docReads.value].reverse().find((d) => !d.done) ?? docReads.value.at(-1)
  return active ? venueFromDocPath(active.path) : ''
})

// A web search is running (or was the last activity) but no venue doc read is active.
const searching = computed(() => searches.value.some((s) => !s.done))

const statusLabel = computed(() => {
  switch (phase.value) {
    case 'reading-docs':
      if (searching.value) return t('widget.activity.searching')
      return latestVenue.value
        ? t('widget.activity.reading', { venue: latestVenue.value.toUpperCase() })
        : t('widget.activity.readingGeneric')
    case 'writing':
      return t('widget.activity.writing')
    case 'repairing':
      return t('widget.activity.repairing')
    case 'done':
      return t('widget.activity.done')
    case 'error':
      return t('widget.activity.error')
    case 'thinking':
    default:
      return t('widget.activity.thinking')
  }
})

const busy = computed(() => phase.value !== 'done' && phase.value !== 'error')

// Auto-scroll the reasoning panel as summarized thinking streams in.
const thinkEl = ref<HTMLElement | null>(null)
watch(thinking, async () => {
  await nextTick()
  const el = thinkEl.value
  if (el) el.scrollTop = el.scrollHeight
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2">
    <!-- Status line -->
    <div class="flex shrink-0 items-center gap-2 text-xs font-medium text-highlighted">
      <UIcon
        :name="busy ? 'i-lucide-loader-circle' : phase === 'error' ? 'i-lucide-triangle-alert' : 'i-lucide-check'"
        :class="['size-3.5', busy ? 'animate-spin text-primary' : phase === 'error' ? 'text-error' : 'text-primary']"
      />
      <span>{{ statusLabel }}</span>
    </div>

    <!-- Summarized reasoning -->
    <div
      v-if="thinking"
      ref="thinkEl"
      class="max-h-28 shrink-0 overflow-auto rounded-lg border border-default bg-default/40 p-2 text-[11px] leading-relaxed text-muted"
    >
      <p class="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
        <UIcon name="i-lucide-brain" class="size-3" />
        {{ $t('widget.activity.reasoning') }}
      </p>
      <p class="whitespace-pre-wrap">{{ thinking }}</p>
    </div>

    <!-- Venue reference reads + web searches -->
    <div v-if="docReads.length || searches.length" class="flex shrink-0 flex-wrap gap-1">
      <span
        v-for="(d, i) in docReads"
        :key="`doc-${d.path}-${i}`"
        class="inline-flex items-center gap-1 rounded-md border border-default bg-default/40 px-1.5 py-0.5 text-[10px] text-muted"
      >
        <UIcon
          :name="d.done ? 'i-lucide-check' : 'i-lucide-loader-circle'"
          :class="['size-2.5', d.done ? 'text-success' : 'animate-spin text-primary']"
        />
        {{ venueFromDocPath(d.path).toUpperCase() || d.path }}
      </span>
      <span
        v-for="(s, i) in searches"
        :key="`search-${i}`"
        class="inline-flex items-center gap-1 rounded-md border border-default bg-default/40 px-1.5 py-0.5 text-[10px] text-muted"
      >
        <UIcon
          :name="s.done ? 'i-lucide-check' : 'i-lucide-loader-circle'"
          :class="['size-2.5', s.done ? 'text-success' : 'animate-spin text-primary']"
        />
        <UIcon name="i-lucide-globe" class="size-2.5" />
        <span class="max-w-[10rem] truncate">{{ s.query || $t('widget.activity.searching') }}</span>
      </span>
    </div>

    <!-- Streaming code -->
    <div v-if="!hideCode" class="min-h-0 flex-1 overflow-auto">
      <CodeBlock :code="streamedCode || $t('widget.generatingComment')" />
    </div>
  </div>
</template>
