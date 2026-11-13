<script setup lang="ts">
// The edit view of the Links tab: re-prompt a Link (AI codegen), toggle
// enable/direction, restore a version, hand-edit the code, or read its runtime
// logs. Operates on the Link identified by `linkId`; reuses CodeTab /
// VersionHistory / WidgetLogPanel since a Link's history has the same shape as a
// widget's. Generation hands control back to the host via the `generated` event.
import { computed, ref, watch } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { useLinkLogs } from '~/composables/links/useLinkLogs'
import { useLinkableWidgets } from '~/composables/links/useLinkableWidgets'
import { getWidgetRecord } from '~/widgets/db'
import { activeLinkCode, type Link } from '~/widgets/db/linkDb'
import { scannableCode } from '~/widgets/files'
import { scanBusTopics, scanWireTopics, topicMismatches } from '~/widgets/busTopics'

const props = defineProps<{
  linkId: string
  widgetId: string
  /** The widget this editor is open on. Needed because `titleFor` resolves the OTHER
   *  endpoints only — useLinkableWidgets excludes the current widget by design — so an
   *  advisory about this side would otherwise call it "Unknown widget". */
  widgetTitle: string
  /** A prompt the natural-language composer already resolved (LinksNlComposer):
   *  generation starts on open instead of waiting for the user to retype it. */
  autoPrompt?: string
}>()
const emit = defineEmits<{ back: [], generated: [] }>()

const { t } = useI18n({ useScope: 'global' })
const links = useLinks()
const { generating, streamedCode, error } = links
const linkLogs = useLinkLogs()

// The AI layer's typed failures carry a machine CODE as their message
// (see ~/codegen/credits) — printing it verbatim, as this did, showed the user
// "ai_unavailable" and left them to guess. Translate the ones that mean something
// specific; anything else is a real diagnostic and keeps its detail.
const AI_ERROR_KEYS: Record<string, string> = {
  ai_unavailable: 'links.aiUnavailable',
  ai_stream_interrupted: 'links.aiInterrupted',
  insufficient_credits: 'links.needCredits',
  auth_required: 'links.needAuth'
}
const errorText = computed(() => {
  const raw = error.value
  if (!raw) return ''
  const key = AI_ERROR_KEYS[raw]
  return key ? t(key) : raw
})

const { titleFor } = useLinkableWidgets(() => props.widgetId)
const editing = computed(() => links.links.value.find((l) => l.id === props.linkId) ?? null)

// The other endpoint + a direction glyph, from THIS widget's point of view.
function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleFor(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

const promptText = ref('')
// The edit screen shows either the link's code (+ history) or its runtime logs.
const editTab = ref<'code' | 'logs'>('code')
const codeDraft = ref('')

// Runtime console output / errors captured from this link's hidden iframe
// (see useLinkLogs / LinkRuntime), shown so a misbehaving link is debuggable.
const linkLogEntries = computed(() => linkLogs.get(props.linkId))
const linkLogErrorCount = computed(() => linkLogEntries.value.filter((l) => l.level === 'error').length)
/** Per-endpoint advisories: which side of this wire doesn't speak the event bus. */
const endpointWarnings = ref<string[]>([])
// True the instant Generate is clicked — covers the (slow) title step that runs
// before `generating` flips, so the button shows a loading state right away and a
// second click can't fire a duplicate generation.
const submitting = ref(false)
const busy = computed(() => submitting.value || generating.value)
// The planner already named this link, so the auto-title step below would spend a
// call to rename it to something less specific.
const preNamed = ref(false)

function syncDraft() {
  const l = editing.value
  codeDraft.value = l ? activeLinkCode(l) : ''
}

const activeVersion = computed(() => {
  const l = editing.value
  if (!l || !l.activeVersionId) return null
  return l.versions.find((v) => v.id === l.activeVersionId) ?? null
})
const history = computed(() => (editing.value ? [...editing.value.versions].reverse() : []))
const isModified = computed(() => (editing.value ? codeDraft.value !== activeLinkCode(editing.value) : false))

// Each check reads two widget records asynchronously; a newer one (direction flipped,
// code regenerated, another wire opened) must not be overwritten by an older answer.
let checkSeq = 0

/**
 * Advisory: a wire between two widgets that don't speak the event bus is the single
 * most common way wiring "does nothing", and it is invisible — both endpoints look
 * fine, the wire's code is correct, and no error is raised anywhere.
 *
 * Checked PER DIRECTION rather than as one "may not be wired" hedge: on a one-way wire
 * the source has to emit and the target has to react, and those are different fixes on
 * different widgets. Saying which widget needs what is the difference between a warning
 * someone can act on and one they can only worry about.
 */
async function checkEndpoints(link: Link) {
  const seq = ++checkSeq
  const [a, b] = await Promise.all([
    getWidgetRecord(link.sourceWidgetId),
    getWidgetRecord(link.targetWidgetId)
  ])
  if (seq !== checkSeq) return
  endpointWarnings.value = []
  if (!a || !b) return
  // EVERY frontend file, not `version.code`: that is the entry module alone, and a
  // multi-file widget's ctx.emit / ctx.on usually sit in a sub-module — reading only
  // index.js told people a perfectly wired widget "never emits events".
  const codeOf = (rec: { versions: { id: string, code: string }[], activeVersionId: string | null }) =>
    scannableCode(rec.versions.find((v) => v.id === rec.activeVersionId))
  const nameOf = (id: string) =>
    (id === props.widgetId ? props.widgetTitle : titleFor(id)) || t('links.unknownWidget')
  const wire = scanWireTopics(activeLinkCode(link))

  const out: string[] = []
  // A is the source: it drives the wire, so it has to emit. B receives, so it has to
  // react. A two-way wire needs both of both. `listens`/`sends` are what the wire's own
  // code asks of that side, for the topic-level check below.
  const sides = [
    { id: link.sourceWidgetId, code: codeOf(a), needsEmit: true, needsReact: link.bidirectional, listens: wire.fromA, sends: wire.toA },
    { id: link.targetWidgetId, code: codeOf(b), needsEmit: link.bidirectional, needsReact: true, listens: wire.fromB, sends: wire.toB }
  ]
  for (const side of sides) {
    // A widget with no code at all is not yet built; the empty-widget state says that
    // far better than an event advisory would.
    if (!side.code.trim()) continue
    const bus = scanBusTopics(side.code)
    const name = nameOf(side.id)
    // Coarse first: an endpoint that doesn't speak the bus at all needs a re-prompt, and
    // naming topics it doesn't use would only bury that.
    if (side.needsEmit && !bus.emitsAny) out.push(t('links.endpointNeedsEmit', { name }))
    if (side.needsReact && !bus.reactsAny) out.push(t('links.endpointNeedsReact', { name }))
    // Then per topic: the wire is generated and the widget speaks the bus, but they
    // disagree on a NAME — the wire waits for `symbol` and the widget emits `ticker`.
    // That wire is correct code that will never fire, and nothing else would say so.
    const { notEmitted, notHeard } = topicMismatches(
      { listens: side.needsEmit ? side.listens : [], sends: side.needsReact ? side.sends : [] },
      bus
    )
    for (const topic of notEmitted) {
      out.push(t('links.endpointTopicNotEmitted', { name, topic, topics: bus.emits.join(', ') }))
    }
    for (const topic of notHeard) {
      out.push(t('links.endpointTopicNotHeard', { name, topic, topics: bus.reacts.join(', ') }))
    }
  }
  endpointWarnings.value = out
}

// Re-init whenever the edited link changes (covers mount + switching links).
watch(() => props.linkId, () => {
  promptText.value = ''
  preNamed.value = false
  editTab.value = 'code'
  syncDraft()
  const l = editing.value
  if (l) void checkEndpoints(l)
}, { immediate: true })

// Flipping direction changes what each endpoint has to be able to do, and re-generating
// may be what taught a widget to emit in the first place.
// The active CODE too, not just its version id: "Update current" rewrites the code in
// place, and the topic check reads what the wire's code asks for.
watch(() => [editing.value?.bidirectional, editing.value?.activeVersionId, editing.value ? activeLinkCode(editing.value) : ''], () => {
  const l = editing.value
  if (l) void checkEndpoints(l)
})

// Arriving from a sentence: the link exists and is named, and the instruction is
// ready — generate straight away so the user lands on the stream, not on a form
// pre-filled with words they already wrote. Registered after the reset above so it
// wins on mount.
watch(() => props.autoPrompt, (text) => {
  const seed = text?.trim()
  if (!seed || busy.value) return
  promptText.value = seed
  preNamed.value = true
  void onGenerate()
}, { immediate: true })

async function onGenerate() {
  if (busy.value) return
  const text = promptText.value.trim()
  if (!text) return
  submitting.value = true
  try {
    const l = editing.value
    // Auto-name the link from its first prompt.
    if (l && !l.versions.length && !preNamed.value) {
      const title = await links.generateTitle(text)
      if (title) await links.rename(l.id, title)
    }
    const res = await links.generate(props.linkId, text)
    if (res) {
      promptText.value = ''
      syncDraft()
      // Done — hand control back to the host, which returns to the widget view
      // (the link is already live via the reactive Links store / LinksHost).
      emit('generated')
    }
  } finally {
    submitting.value = false
  }
}

async function onRestore(versionId: string) {
  await links.restore(props.linkId, versionId)
  syncDraft()
}
async function onSaveCode() {
  if (await links.saveCode(props.linkId, codeDraft.value)) syncDraft()
}
async function onUpdateCurrent() {
  if (await links.updateCurrent(props.linkId, codeDraft.value)) syncDraft()
}
function onCancelCode() {
  syncDraft()
}
</script>

<template>
  <!-- min-w-0 for the same reason as LinksTabList's root: without it the row of
       switches and keyboard hints below sets a min-content floor and the whole editor
       renders wider than the panel that clips it. -->
  <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
    <div class="flex shrink-0 items-center gap-1">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="$t('links.backToLinks')"
        @click="emit('back')"
      />
      <UiEditableLabel
        v-if="editing"
        :model-value="editing.title"
        :editable="true"
        @update:model-value="links.rename(editing!.id, $event)"
      />
      <span v-if="editing" class="ml-auto max-w-[45%] truncate text-[11px] text-dimmed">
        {{ arrow(editing) }} {{ other(editing).title }}
      </span>
    </div>

    <!-- The link was deleted (another tab, or the list behind this view). Everything
         below still rendered and still took input, but generate() silently no-ops on a
         missing link — so the editor answered a prompt with nothing at all. -->
    <div v-if="!editing" class="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
      <UIcon name="i-lucide-unlink" class="size-5 text-dimmed" />
      <p class="text-[12px] text-muted">{{ $t('links.linkGone') }}</p>
      <UButton size="xs" color="neutral" variant="subtle" :label="$t('links.backToLinks')" @click="emit('back')" />
    </div>

    <template v-else>
      <p
        v-for="warning in endpointWarnings"
        :key="warning"
        class="shrink-0 rounded-md bg-warning/10 px-2 py-1 text-[11px] leading-snug text-warning"
      >
        {{ warning }}
      </p>

      <textarea
        v-model="promptText"
        :disabled="busy"
        :placeholder="$t('links.describePlaceholder')"
        class="h-20 shrink-0 resize-none rounded-lg border border-default bg-default/40 p-2 text-sm outline-none focus:border-primary/60"
        @keydown.enter.meta.prevent="onGenerate"
        @keydown.enter.ctrl.prevent="onGenerate"
      />
      <!-- Wraps: at a narrow panel width the two switches used to push the Generate
           button off the right edge of the row. -->
      <div class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <UButton
          size="xs"
          color="primary"
          icon="i-lucide-wand-sparkles"
          :loading="busy"
          :disabled="!promptText.trim()"
          @click="onGenerate"
        >
          <span class="flex items-center gap-1.5">
            {{ activeVersion ? $t('links.regenerate') : $t('links.generate') }}
            <span v-if="!generating" class="flex items-center gap-0.5 opacity-75">
              <UKbd value="meta" size="sm" />
              <UKbd value="enter" size="sm" />
            </span>
          </span>
        </UButton>
        <UButton
          v-if="generating"
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-square"
          :label="$t('links.stop')"
          @click="links.cancel()"
        />
        <USwitch
          :model-value="editing.bidirectional"
          size="xs"
          :label="$t('links.twoWay')"
          @update:model-value="links.setBidirectional(editing!.id, $event)"
        />
        <USwitch
          :model-value="editing.enabled"
          size="xs"
          :label="$t('links.enabled')"
          @update:model-value="links.toggle(editing!.id, $event)"
        />
      </div>

      <p v-if="errorText" class="shrink-0 text-xs text-error">{{ errorText }}</p>

      <!-- Live stream while generating (busy also covers the title step). -->
      <div v-if="busy" class="min-h-40 flex-1 overflow-auto">
        <LinksWaitingAscii v-if="!streamedCode.trim()" />
        <CodeBlock v-else :code="streamedCode" />
      </div>

      <!-- Code (view/edit) + history, or the link's runtime logs -->
      <template v-else>
        <!-- Nothing to test until there is code to run it. -->
        <LinksTestBar
          v-if="activeVersion"
          :link="editing"
          :widget-id="widgetId"
          :other-title="other(editing).title"
        />

        <!-- Code / Logs switch. Logs carry an error-count chip like the widget panel. -->
        <div class="flex shrink-0 gap-1">
          <UButton
            size="xs"
            :variant="editTab === 'code' ? 'soft' : 'ghost'"
            :color="editTab === 'code' ? 'primary' : 'neutral'"
            :label="$t('links.code')"
            @click="editTab = 'code'"
          />
          <UChip :show="linkLogErrorCount > 0" color="error" size="sm" :inset="true">
            <UButton
              size="xs"
              :variant="editTab === 'logs' ? 'soft' : 'ghost'"
              :color="editTab === 'logs' ? 'primary' : 'neutral'"
              :label="$t('links.logs')"
              @click="editTab = 'logs'"
            />
          </UChip>
        </div>

        <template v-if="editTab === 'code'">
          <CodeTab
            v-model="codeDraft"
            :active-version="activeVersion"
            :is-modified="isModified"
            @save="onSaveCode"
            @update-current="onUpdateCurrent"
            @cancel="onCancelCode"
          />
          <WidgetsVersionHistory
            :history="history"
            :active-version-id="editing?.activeVersionId ?? null"
            @restore="onRestore"
          />
        </template>

        <!-- Logs tab -->
        <div v-else class="min-h-40 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
          <WidgetsLogPanel
            :entries="linkLogEntries"
            @clear="linkLogs.clear(linkId)"
          />
        </div>
      </template>
    </template>
  </div>
</template>
