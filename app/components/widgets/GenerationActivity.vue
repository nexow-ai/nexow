<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useWidgetGeneration, type WidgetAgentLane } from '~/composables/codegen/useWidgetGeneration'
import { useGenerationStatus } from '~/composables/codegen/useGenerationStatus'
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
    /** Status line down to a typing indicator, and the reference chips + code left to
     *  the composer's build stage (WidgetsCodeStream) below — repeating THOSE in the
     *  bubble gave the same run two competing, differently-clipped readouts. The
     *  reasoning is the exception: it now shows here, in the thread, rather than in
     *  the build stage — see CodeStream.vue for why it moved. */
    compact?: boolean
  }>(),
  { hideCode: false, compact: false }
)
const { t } = useI18n({ useScope: 'global' })
const { thinking, docReads, searches, probes, agents, streamedCode } = useWidgetGeneration(props.widgetId)
// `phase` comes from useGenerationStatus, not directly off useWidgetGeneration: it
// falls back to the mirrored REMOTE phase (a background/cross-device build) whenever
// nothing is streaming in this tab, so the icon here agrees with the label instead of
// freezing on the local default.
const { statusLabel, busy, phase } = useGenerationStatus(props.widgetId)

// Concurrent agent lanes (today: the verifier that lints + probes the written module
// while the model finishes its prose). One chip per agent so every worker of the
// build is visible, not just the main builder the status line narrates.
function agentLabel(a: WidgetAgentLane): string {
  if (a.state === 'working') {
    return a.count ? t('widget.activity.verifierChecking', { count: a.count }) : t('widget.activity.verifierWorking')
  }
  return a.issues ? t('widget.activity.verifierIssues', { count: a.issues }) : t('widget.activity.verifierClean')
}
const agentLanes = computed(() =>
  agents.value.map((a) => ({
    ...a,
    label: agentLabel(a),
    icon: a.state === 'working' ? 'i-lucide-loader-circle' : a.issues ? 'i-lucide-wrench' : 'i-lucide-shield-check'
  }))
)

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
    <!-- Compact (in the pending chat bubble): the build stage right below still spells
         out the chips and the code, and printing those in both places put the same
         thing on screen twice for one run. The bubble keeps only the sign that a reply
         is coming — and keeps the sentence for screen readers, who have no stage to
         look at. The reasoning panel below this is the one thing NOT deferred to the
         stage; it renders here regardless of compact. -->
    <div v-if="compact" class="flex items-center gap-2" role="status" aria-live="polite">
      <span v-if="busy" class="ga-dots" aria-hidden="true"><i /><i /><i /></span>
      <UIcon
        v-else
        :name="phase === 'error' ? 'i-lucide-triangle-alert' : 'i-lucide-check'"
        :class="['size-3.5 shrink-0', phase === 'error' ? 'text-error' : 'text-primary']"
      />
      <span class="sr-only">{{ statusLabel }}</span>
      <!-- The one chip the compact form does print: a concurrent agent (the verifier)
           working ALONGSIDE the model. The stage below narrates the builder; this is
           the only place the second worker of the turn is visible from the thread. -->
      <span
        v-for="a in agentLanes"
        :key="`agent-${a.id}`"
        class="inline-flex min-w-0 items-center gap-1 rounded-md border border-default bg-default/40 px-1.5 py-0.5 text-[10px] text-muted"
      >
        <UIcon
          :name="a.icon"
          :class="['size-2.5 shrink-0', a.state === 'working' ? 'animate-spin text-primary' : a.issues ? 'text-warning' : 'text-success']"
        />
        <span class="truncate">{{ a.label }}</span>
      </span>
    </div>

    <!-- Status line -->
    <div v-else class="flex min-w-0 shrink-0 items-center gap-2 text-xs font-medium text-highlighted">
      <UIcon
        :name="busy ? 'i-lucide-loader-circle' : phase === 'error' ? 'i-lucide-triangle-alert' : 'i-lucide-check'"
        :class="['size-3.5 shrink-0', busy ? 'animate-spin text-primary' : phase === 'error' ? 'text-error' : 'text-primary']"
      />
      <span class="min-w-0 truncate">{{ statusLabel }}</span>
    </div>

    <!-- Summarized reasoning. Shown in BOTH forms — this is the one thing the compact
         chat-bubble form does still print live, rather than leaving it to the build
         stage below (see CodeStream.vue). -->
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

    <!-- Concurrent agent lanes (the verifier), full form -->
    <div v-if="agentLanes.length && !compact" class="flex shrink-0 flex-wrap gap-1">
      <span
        v-for="a in agentLanes"
        :key="`agent-${a.id}`"
        class="inline-flex items-center gap-1 rounded-md border border-default bg-default/40 px-1.5 py-0.5 text-[10px] text-muted"
      >
        <UIcon
          :name="a.icon"
          :class="['size-2.5', a.state === 'working' ? 'animate-spin text-primary' : a.issues ? 'text-warning' : 'text-success']"
        />
        {{ a.label }}
      </span>
    </div>

    <!-- Venue reference reads + web searches + endpoint probes -->
    <div v-if="(docReads.length || searches.length || probes.length) && !compact" class="flex shrink-0 flex-wrap gap-1">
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
      <span
        v-for="(p, i) in probes"
        :key="`probe-${p.host}-${i}`"
        class="inline-flex items-center gap-1 rounded-md border border-default bg-default/40 px-1.5 py-0.5 text-[10px] text-muted"
      >
        <UIcon
          :name="p.done ? 'i-lucide-check' : 'i-lucide-loader-circle'"
          :class="['size-2.5', p.done ? 'text-success' : 'animate-spin text-primary']"
        />
        <UIcon name="i-lucide-radio-tower" class="size-2.5" />
        <span class="max-w-[10rem] truncate">{{ p.host || $t('widget.activity.probing') }}</span>
      </span>
    </div>

    <!-- Streaming code -->
    <div v-if="!hideCode && !compact" class="min-h-0 flex-1 overflow-auto">
      <CodeBlock :code="streamedCode || $t('widget.generatingComment')" />
    </div>
  </div>
</template>

<style scoped>
/* "A reply is on its way" — the chat convention, which needs no wording. */
.ga-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.ga-dots i {
  display: block;
  height: 4px;
  width: 4px;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: ga-dots 1.1s ease-in-out infinite;
}

.ga-dots i:nth-child(2) {
  animation-delay: 150ms;
}

.ga-dots i:nth-child(3) {
  animation-delay: 300ms;
}

@keyframes ga-dots {
  0%,
  100% {
    opacity: 0.3;
    transform: translateY(0);
  }
  50% {
    opacity: 1;
    transform: translateY(-2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ga-dots i {
    animation: none;
    opacity: 0.7;
  }
}
</style>
