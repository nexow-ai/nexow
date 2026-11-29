<script setup lang="ts">
// One tool/connection/action step, rendered as a terminal "command" card: a mono
// header (icon · command · arg preview) with a live status (spinner → ✓/✗) and an
// expandable body showing the raw input and result. Built from theme tokens so it
// follows the app theme in both the CRT and calm Copilot skins.
//
// A BUILD step is the exception: when the step is generating a widget it shows
// that widget's source arriving line by line (CopilotBuildStream) instead of the
// tool's input JSON — the JSON was never the interesting part of "build me a
// chart", and the code is. It opens by itself and stays open while it writes.
import type { CopilotEvent } from '~/copilot/copilotTypes'
import { copilotKindIcon } from '~/copilot/copilotTypes'
import type { CopilotLinkInfo, CopilotWireResult } from '~/copilot/copilotTools'
import { guessCodeLanguage } from '~/components/code/codeLang'

type ToolEvent = Extract<CopilotEvent, { type: 'tool' }>

const props = defineProps<{ event: ToolEvent }>()
const { t } = useI18n({ useScope: 'global' })

/** A widget build drives the code window instead of the input JSON. */
const build = computed(() => props.event.build)

const open = ref(false)
// A build opens itself: the point of the step is watching the module being
// written, and a card the user has to expand mid-stream shows them nothing.
watch(
  build,
  (b) => {
    if (b) open.value = true
  },
  { immediate: true }
)

/** What a build was asked to make: the prompt(s) the Copilot wrote for the widget
 *  builder — one for create/refine, one per widget for a whole dashboard. Shown above
 *  the code so the user sees what was asked, not just a box thinking. */
const prompts = computed(() => {
  const input = (props.event.input ?? {}) as Record<string, unknown>
  if (typeof input.prompt === 'string' && input.prompt.trim()) return [{ title: '', prompt: input.prompt.trim() }]
  if (!Array.isArray(input.widgets)) return []
  return input.widgets.flatMap((w) => {
    const o = (w ?? {}) as Record<string, unknown>
    return typeof o.prompt === 'string' && o.prompt.trim() ? [{ title: typeof o.title === 'string' ? o.title : '', prompt: o.prompt.trim() }] : []
  })
})
const isBuildStep = computed(() => !!build.value || ['create_widget', 'refine_widget', 'build_dashboard'].includes(props.event.name))

const icon = computed(() => copilotKindIcon(props.event.kind))

// The wire steps, said in the user's language. Their result body is the text the MODEL
// read (English, with ids) — right for the expanded card, unreadable as the headline.
// So the card carries what happened, on a line under its header:
// "Wired Watchlist → Chart · “Symbol relay”".
const wireSummary = computed(() => {
  const e = props.event
  if (e.name === 'link_widgets') {
    if (e.status === 'error') return t('copilot.wire.failed')
    const m = e.meta as Partial<CopilotWireResult> | undefined
    if (e.status !== 'done' || !m?.id) return ''
    const route = `${m.sourceTitle ?? ''} ${m.bidirectional ? '↔' : '→'} ${m.targetTitle ?? ''}`
    return t(m.updated ? 'copilot.wire.rewired' : 'copilot.wire.made', { route, title: m.title ?? '' })
  }
  if (e.name === 'list_links' && e.status === 'done') {
    const links = (e.meta as { links?: CopilotLinkInfo[] } | undefined)?.links ?? []
    const idle = links.filter((l) => !l.enabled || !l.hasCode).length
    const listed = t('copilot.wire.listed', { count: links.length }, links.length)
    return idle ? `${listed} · ${t('copilot.wire.idle', { count: idle })}` : listed
  }
  return ''
})

// A compact one-line argument preview: the first meaningful string in the input. A
// wire's first strings are two widget ids, so it previews what it was asked to do.
const argPreview = computed(() => {
  const input = props.event.input ?? {}
  const asked = props.event.name === 'link_widgets' && typeof input.behavior === 'string' ? input.behavior : ''
  const first = (asked.trim() ? asked : Object.values(input).find((v) => typeof v === 'string' && v.trim().length)) as string | undefined
  if (!first) return ''
  const flat = first.replace(/\s+/g, ' ').trim()
  return flat.length > 64 ? `${flat.slice(0, 64)}…` : flat
})

const duration = computed(() => {
  const ms = props.event.durationMs
  if (ms == null) return ''
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
})

const inputJson = computed(() => {
  try {
    return JSON.stringify(props.event.input ?? {}, null, 2)
  } catch {
    return String(props.event.input)
  }
})

const resultLang = computed(() => guessCodeLanguage(props.event.resultText ?? ''))
</script>

<template>
  <div
    class="copilot-tool overflow-hidden rounded-md border text-xs"
    :class="event.status === 'error' ? 'border-error/40 bg-error/5' : 'border-default bg-elevated/50'"
  >
    <button
      type="button"
      class="flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-elevated"
      @click="open = !open"
    >
      <UIcon :name="icon" class="size-3.5 shrink-0 text-primary" />
      <span class="font-mono font-medium text-highlighted">{{ event.title }}</span>
      <span v-if="argPreview" class="min-w-0 flex-1 truncate font-mono text-muted">{{ argPreview }}</span>
      <span v-else class="flex-1" />
      <span v-if="duration" class="shrink-0 font-mono text-[10px] text-dimmed">{{ duration }}</span>
      <UIcon
        v-if="event.status === 'running'"
        name="i-lucide-loader-2"
        class="size-3.5 shrink-0 animate-spin text-primary"
        :aria-label="t('copilot.stepRunning')"
      />
      <UIcon
        v-else-if="event.status === 'error'"
        name="i-lucide-x"
        class="size-3.5 shrink-0 text-error"
        :aria-label="t('copilot.stepError')"
      />
      <UIcon
        v-else
        name="i-lucide-check"
        class="size-3.5 shrink-0 text-primary"
        :aria-label="t('copilot.stepDone')"
      />
    </button>
    <!-- Its own line, not squeezed into the header: the Copilot panel is narrow, and
         beside the command and timing a summary truncated to nothing. -->
    <p
      v-if="wireSummary"
      class="border-t border-default/60 px-2 py-1 text-[11px] leading-snug"
      :class="event.status === 'error' ? 'text-error' : 'text-muted'"
      data-testid="wire-summary"
    >{{ wireSummary }}</p>

    <div v-if="open" class="border-t border-default/60">
      <!-- What the build was asked: the Copilot's prompt(s) to the widget builder. -->
      <div v-if="isBuildStep && prompts.length" class="px-2 py-1.5" data-testid="build-prompts">
        <p class="mb-0.5 text-[10px] uppercase tracking-wide text-dimmed">{{ t('copilot.stepPrompt', prompts.length) }}</p>
        <div class="max-h-40 space-y-1.5 overflow-auto">
          <div v-for="(p, i) in prompts" :key="i" class="rounded border border-default/60 bg-default/40 px-2 py-1">
            <p v-if="p.title" class="font-medium text-highlighted">{{ p.title }}</p>
            <p class="whitespace-pre-wrap break-words text-muted">{{ p.prompt }}</p>
          </div>
        </div>
      </div>

      <!-- Building a widget: the source, live. -->
      <div v-if="build" class="px-2 py-1.5">
        <CopilotBuildStream :build="build" :running="event.status === 'running'" />
      </div>

      <div v-else-if="!(isBuildStep && prompts.length) && event.input && Object.keys(event.input).length" class="px-2 py-1.5">
        <p class="mb-0.5 text-[10px] uppercase tracking-wide text-dimmed">{{ t('copilot.stepInput') }}</p>
        <div class="max-h-40 overflow-auto">
          <CodeBlock :code="inputJson" language="json" />
        </div>
      </div>

      <!-- A build's result is a one-line confirmation; the code above is the story,
           so it reads as a plain caption rather than a second code block. -->
      <p
        v-if="event.resultText && build"
        class="border-t border-default/60 px-2 py-1.5 text-[11px] text-muted"
      >{{ event.resultText }}</p>
      <div v-else-if="event.resultText" class="border-t border-default/60 px-2 py-1.5">
        <p class="mb-0.5 text-[10px] uppercase tracking-wide text-dimmed">{{ t('copilot.stepResult') }}</p>
        <div class="max-h-56 overflow-auto">
          <CodeBlock :code="event.resultText" :language="resultLang" />
        </div>
      </div>
    </div>
  </div>
</template>
