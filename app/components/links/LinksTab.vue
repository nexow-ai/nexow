<script setup lang="ts">
// The "Links" tab of the widget editor. Lists every Link touching this widget
// (as source or target), lets you create a new one to a sibling widget, and edit
// a Link by re-prompting (AI codegen), toggling enable/direction, restoring a
// version, or hand-editing the code. Reuses CodeTab / VersionHistory / CodeBlock
// since a Link's version history has the same shape as a widget's.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Widget } from '~/composables/useDashboards'
import { useLinks } from '~/composables/useLinks'
import { useLinkLogs } from '~/composables/useLinkLogs'
import { getWidgetRecord } from '~/utils/widgetDb'
import { activeLinkCode, type Link } from '~/utils/linkDb'

const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    siblings?: Widget[]
    /** When set (canvas "Link to…" gesture), prefill the new-link target. */
    prefillTargetId?: string
  }>(),
  { siblings: () => [] }
)

// `consumed` — the prefilled target has been handled, so the host can clear it
// (one-shot) and we don't re-open the editor on later tab switches.
// `generated` — a link's code finished generating; the host returns to the
// widget view so the wiring is live immediately.
const emit = defineEmits<{ consumed: []; generated: [] }>()

const { t } = useI18n()

const links = useLinks()
const { generating, streamedCode, error } = links
const linkLogs = useLinkLogs()

onMounted(links.load)

// Siblings on the same dashboard, excluding self — the linkable targets.
const linkable = computed(() => props.siblings.filter((w) => w.id !== props.widgetId))
const titleById = computed(() => {
  const m = new Map<string, string>()
  for (const w of props.siblings) m.set(w.id, w.title)
  return m
})
const selectItems = computed(() => linkable.value.map((w) => ({ label: w.title, value: w.id })))

const myLinks = computed(() =>
  links.links.value.filter((l) => l.sourceWidgetId === props.widgetId || l.targetWidgetId === props.widgetId)
)

// The other endpoint + a direction glyph, from THIS widget's point of view.
function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleById.value.get(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

// ---- view state ----
const view = ref<'list' | 'edit'>('list')
const editingId = ref<string | null>(null)
const editing = computed(() =>
  editingId.value ? links.links.value.find((l) => l.id === editingId.value) ?? null : null
)

// new-link form
const newTargetId = ref<string>('')
const newBidirectional = ref(false)

// Completing a canvas link gesture lands straight on the edit screen: open the
// existing link if these two are already connected (either direction), otherwise
// create one and open it.
async function openForTarget(targetId: string) {
  await links.load()
  const existing = links.links.value.find(
    (l) =>
      (l.sourceWidgetId === props.widgetId && l.targetWidgetId === targetId) ||
      (l.sourceWidgetId === targetId && l.targetWidgetId === props.widgetId)
  )
  if (existing) {
    openEdit(existing.id)
  } else {
    const link = await links.create({ sourceWidgetId: props.widgetId, targetWidgetId: targetId })
    openEdit(link.id)
  }
}

watch(
  () => props.prefillTargetId,
  (id) => {
    if (id && linkable.value.some((w) => w.id === id)) {
      emit('consumed')
      void openForTarget(id)
    }
  },
  { immediate: true }
)

// edit form
const promptText = ref('')
// The edit screen shows either the link's code (+ history) or its runtime logs.
const editTab = ref<'code' | 'logs'>('code')
const codeMode = ref<'view' | 'edit'>('view')
const codeDraft = ref('')

// Runtime console output / errors captured from this link's hidden iframe
// (see useLinkLogs / LinkRuntime), shown so a misbehaving link is debuggable.
const linkLogEntries = computed(() => (editingId.value ? linkLogs.get(editingId.value) : []))
const linkLogErrorCount = computed(() => linkLogEntries.value.filter((l) => l.level === 'error').length)
const endpointsNeedEvents = ref(false)
// True the instant Generate is clicked — covers the (slow) title step that runs
// before `generating` flips, so the button shows a loading state right away and a
// second click can't fire a duplicate generation.
const submitting = ref(false)
const busy = computed(() => submitting.value || generating.value)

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

// Advisory: warn if either endpoint's code doesn't emit/react to events yet.
async function checkEndpoints(link: Link) {
  endpointsNeedEvents.value = false
  const [a, b] = await Promise.all([
    getWidgetRecord(link.sourceWidgetId),
    getWidgetRecord(link.targetWidgetId)
  ])
  const codeOf = (rec?: { versions: { id: string; code: string }[]; activeVersionId: string | null }) =>
    rec?.versions.find((v) => v.id === rec.activeVersionId)?.code ?? ''
  const wired = (code: string) => code.includes('ctx.emit(') || code.includes('ctx.on(')
  endpointsNeedEvents.value = !!a && !!b && (!wired(codeOf(a)) || !wired(codeOf(b)))
}

function openEdit(id: string) {
  editingId.value = id
  view.value = 'edit'
  promptText.value = ''
  editTab.value = 'code'
  codeMode.value = 'view'
  syncDraft()
  const l = links.links.value.find((x) => x.id === id)
  if (l) void checkEndpoints(l)
}

// A link auto-created by a canvas gesture but never described carries no code and
// no behaviour — discard it when the user leaves it, so abandoned links don't pile
// up (and don't draw stray lines on the canvas).
async function discardEmpty(id: string | null) {
  if (!id) return
  const l = links.links.value.find((x) => x.id === id)
  if (l && l.versions.length === 0) await links.remove(id)
}

async function backToList() {
  const id = editingId.value
  view.value = 'list'
  editingId.value = null
  await discardEmpty(id)
}

onBeforeUnmount(() => {
  // Leaving the editor (tab switch / closing the widget editor) without ever
  // generating drops the empty placeholder link.
  void discardEmpty(editingId.value)
})

async function createLink() {
  if (!newTargetId.value) return
  const link = await links.create({
    sourceWidgetId: props.widgetId,
    targetWidgetId: newTargetId.value,
    bidirectional: newBidirectional.value
  })
  newTargetId.value = ''
  newBidirectional.value = false
  openEdit(link.id)
}

async function onGenerate() {
  const id = editingId.value
  if (!id || busy.value) return
  const text = promptText.value.trim()
  if (!text) return
  submitting.value = true
  try {
    const l = editing.value
    // Auto-name the link from its first prompt.
    if (l && !l.versions.length) {
      const title = await links.generateTitle(text)
      if (title) await links.rename(l.id, title)
    }
    const res = await links.generate(id, text)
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
  if (!editingId.value) return
  await links.restore(editingId.value, versionId)
  syncDraft()
}
async function onSaveCode() {
  if (editingId.value && (await links.saveCode(editingId.value, codeDraft.value))) syncDraft()
}
async function onUpdateCurrent() {
  if (editingId.value && (await links.updateCurrent(editingId.value, codeDraft.value))) syncDraft()
}

async function removeLink(id: string) {
  await links.remove(id)
  if (editingId.value === id) backToList()
}
</script>

<template>
  <!-- LIST VIEW -->
  <div v-if="view === 'list'" class="flex min-h-0 flex-1 flex-col gap-3">
    <!-- New link -->
    <div class="shrink-0 rounded-lg border border-default bg-default/40 p-2">
      <div class="mb-1.5 text-xs font-medium text-muted">{{ $t('links.newLink') }}</div>
      <p v-if="!linkable.length" class="text-xs text-dimmed">
        {{ $t('links.addWidgetToLink') }}
      </p>
      <div v-else class="flex flex-col gap-2">
        <USelect
          v-model="newTargetId"
          :items="selectItems"
          size="xs"
          :placeholder="$t('links.linkToWidget')"
        />
        <div class="flex items-center justify-between gap-2">
          <USwitch v-model="newBidirectional" size="xs" :label="$t('links.twoWay')" />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-link"
            :label="$t('links.create')"
            :disabled="!newTargetId"
            @click="createLink"
          />
        </div>
      </div>
    </div>

    <!-- Existing links -->
    <div class="min-h-40 flex-1 overflow-auto">
      <p v-if="!myLinks.length" class="text-xs text-dimmed">
        {{ $t('links.noLinksForWidget') }}
      </p>
      <div
        v-for="l in myLinks"
        :key="l.id"
        class="mb-1 flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
        :class="l.enabled ? '' : 'opacity-60'"
      >
        <button class="flex min-w-0 flex-1 items-center gap-1.5 text-left" @click="openEdit(l.id)">
          <UIcon name="i-lucide-link" class="size-3.5 shrink-0 text-dimmed" />
          <span class="truncate text-xs text-highlighted">{{ l.title }}</span>
          <span class="shrink-0 text-[11px] text-dimmed">{{ arrow(l) }} {{ other(l).title }}</span>
        </button>
        <USwitch
          :model-value="l.enabled"
          size="xs"
          :aria-label="l.enabled ? $t('links.disableLink') : $t('links.enableLink')"
          @update:model-value="links.toggle(l.id, $event)"
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('links.deleteLink')"
          @click="removeLink(l.id)"
        />
      </div>
    </div>
  </div>

  <!-- EDIT VIEW -->
  <div v-else class="flex min-h-0 flex-1 flex-col gap-2">
    <div class="flex shrink-0 items-center gap-1">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="$t('links.backToLinks')"
        @click="backToList"
      />
      <UiEditableLabel
        v-if="editing"
        :model-value="editing.title"
        :editable="true"
        @update:model-value="links.rename(editing!.id, $event)"
      />
      <span v-if="editing" class="ml-auto text-[11px] text-dimmed">
        {{ arrow(editing) }} {{ other(editing).title }}
      </span>
    </div>

    <p v-if="endpointsNeedEvents" class="shrink-0 rounded-md bg-warning/10 px-2 py-1 text-[11px] text-warning">
      {{ $t('links.endpointsNeedEvents') }}
    </p>

    <textarea
      v-model="promptText"
      :disabled="busy"
      :placeholder="$t('links.describePlaceholder')"
      class="h-20 shrink-0 resize-none rounded-lg border border-default bg-default/40 p-2 text-sm outline-none focus:border-primary/60"
      @keydown.enter.meta.prevent="onGenerate"
      @keydown.enter.ctrl.prevent="onGenerate"
    />
    <div class="flex shrink-0 items-center gap-2">
      <UButton
        size="xs"
        color="primary"
        :loading="busy"
        :disabled="!promptText.trim()"
        :label="activeVersion ? $t('links.regenerate') : $t('links.generate')"
        icon="i-lucide-wand-sparkles"
        @click="onGenerate"
      />
      <USwitch
        v-if="editing"
        :model-value="editing.bidirectional"
        size="xs"
        :label="$t('links.twoWay')"
        @update:model-value="links.setBidirectional(editing!.id, $event)"
      />
      <USwitch
        v-if="editing"
        :model-value="editing.enabled"
        size="xs"
        :label="$t('links.enabled')"
        @update:model-value="links.toggle(editing!.id, $event)"
      />
    </div>

    <p v-if="error" class="shrink-0 text-xs text-error">{{ error }}</p>

    <!-- Live stream while generating (busy also covers the title step). -->
    <div v-if="busy" class="min-h-40 flex-1 overflow-auto">
      <CodeBlock :code="streamedCode || $t('links.generatingComment')" />
    </div>

    <!-- Code (view/edit) + history, or the link's runtime logs -->
    <template v-else>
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
          v-model:code-mode="codeMode"
          :active-version="activeVersion"
          :is-modified="isModified"
          @save="onSaveCode"
          @update-current="onUpdateCurrent"
        />
        <DashboardVersionHistory
          :history="history"
          :active-version-id="editing?.activeVersionId ?? null"
          @restore="onRestore"
        />
      </template>

      <!-- Logs tab -->
      <div v-else class="min-h-40 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
        <DashboardWidgetLogPanel
          :entries="linkLogEntries"
          @clear="editingId && linkLogs.clear(editingId)"
        />
      </div>
    </template>
  </div>
</template>
