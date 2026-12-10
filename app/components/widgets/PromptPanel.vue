<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useConnections } from '~/composables/connections/useConnections'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab, visibleEditorTabs, WIDGET_EDITOR_TAB_META, type WidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { onStoreChange } from '~/utils/persistence/crossTab'
import { versionOrdinals } from '~/widgets/history'
import { scannableCode, versionFiles } from '~/widgets/files'
import { isAppWidget } from '~/widgets/apps/tree'
import { specCollections } from '~/widgets/apiSpec'
import { describeUpload, type UploadedFile } from '~/widgets/upload'
import type { AssetChange } from '~/widgets/assets'
import type { FileOpsChange } from '~/widgets/fileOps'
import type { DocsChange } from '~/widgets/docsEdit'
import { notify } from '~/utils/notify'
import { type WidgetLogEntry } from '~/widgets/db'

const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    logs?: WidgetLogEntry[]
    /** Prefill the Links tab's new-link target (canvas "Link to…" gesture). */
    linkTargetId?: string
    /** The widget box's footer is showing the editor tabs (and "Show widget") under this
     *  panel — drop the strip at the top rather than show every tab twice. */
    footerTabs?: boolean
  }>(),
  { logs: () => [], linkTargetId: undefined, footerTabs: false }
)

const { t } = useI18n({ useScope: 'global' })
// `savedVersion` distinguishes a real code change (new version) from a plain
// restore, so the host only snapshots the widget to the library when it changed.
// `rename` carries an auto-generated title back to the host on the first prompt.
const emit = defineEmits<{
  generated: [opts?: { savedVersion?: boolean }]
  rename: [title: string]
  clearLogs: []
  linkConsumed: []
  // The Stats tab runs the widget as a live preview; its console output flows up
  // here so View.vue's handleLog persists it exactly like the canvas runtime's.
  log: [WidgetLogEntry]
}>()

const { ensureLoaded } = useConnections()

// A Nexow model needs sign-in (credits); a model on the user's own key needs that key
// on this device. Surface a guided nudge with both paths: add a key, or sign in.
const { mode } = useApiKey()
const { privateReady } = useBuilderProvider()
const auth = useAuth()
const needsKey = computed(() => mode.value === 'private' && !privateReady.value)
const needsAuth = computed(() => mode.value === 'platform' && !auth.isAuthenticated.value)
const needsAiGate = computed(() => needsKey.value || needsAuth.value)

// The prompt tab is now the agentic chat (WidgetsPromptChat, which owns its own
// turn loop + version writes). The panel keeps the Code/Links/Logs tabs and their
// shared editor state; `versions` here backs the Code tab (save / update / draft)
// and the tab-visibility gate.
const versions = useWidgetVersions(() => props.widgetId)
const { activeVersion, selectedVersion, generating, streamedCode } = versions
const view = useWidgetView()

// ---- Which version these tabs are showing ----------------------------------
// The Code and Wires tabs render the version the CHAT's rail is pointing at, not
// whatever the widget happens to be running. The pick lives in shared state
// (useWidgetVersionPick) rather than in each tab's own copy of the record, which is
// what stopped the three tabs from disagreeing: the Code tab used to re-read the
// record on entry and the Wires tab never read it at all, so clicking v4 in the chat
// left them showing two different things.
const scannedCode = computed(() => scannableCode(selectedVersion.value))

/** The selected version's whole tree — what the Docs tab reads. Stored contents, not the
 *  editor draft: the draft only ever holds the ENTRY module, and a doc is never that. */
const selectedFiles = computed(() => versionFiles(selectedVersion.value))

/** `v4` as the rail draws it — same numbering, from the same helper, so the chip and
 *  the rail can't disagree about which commit is which. */
const selectedOrdinal = computed(() => {
  const id = selectedVersion.value?.id
  if (!id) return null
  return versionOrdinals(versions.history.value, versions.record.value?.ancestry ?? []).get(id) ?? null
})

/** Reading an older commit: worth one line of chrome, because everything below it —
 *  the source, the file tree, the wiring — is then about a build that is NOT the one
 *  the widget would run. Absent (and free) in the normal case. */
const readingOlder = computed(() => !!selectedVersion.value && !versions.isLatestSelected.value)

// The rail moved while this panel was mounted. `selectedVersion` resolves the pick
// against THIS instance's copy of the record, so a pick naming a version the copy
// predates would silently fall back to the running one and the Code tab would never
// move. Re-reading on the raw pick id is what closes that.
const versionPick = useWidgetVersionPick()
watch(
  () => versionPick.pickedId(props.widgetId),
  () => { void versions.refresh() }
)

// A build landed — in this tab's chat (it bumps `revision`) or elsewhere (a background
// job, another tab). This copy of the record predates it, and the chat's live preview
// now stays on screen after a build, so without a re-read it kept showing the previous
// version, or the "appears after the first build" placeholder on a new widget.
// Re-reading moves `selectedVersion`, and the watcher below reloads the editor onto it.
const generation = useWidgetGeneration(props.widgetId)
watch(() => generation.revision.value, () => { void versions.refresh() })
let unbindStoreChange: (() => void) | null = null
onMounted(() => {
  unbindStoreChange = onStoreChange('widgets', (id) => {
    if (id === props.widgetId) void versions.refresh()
  })
})
onBeforeUnmount(() => unbindStoreChange?.())

// Shared with the widget header icons so Chat / Wires / Code / Terminal each
// open the matching tab rather than a generic "edit" toggle.
const editorTabs = useWidgetEditorTab()
const tab = computed({
  get: (): WidgetEditorTab => editorTabs.get(props.widgetId),
  set: (value: WidgetEditorTab) => editorTabs.set(props.widgetId, value)
})
const codeDraft = ref('')

// Live preview beside the chat, only when the panel is wide enough to afford it. Width is
// read from the observer (a hidden box reads 0 on mount); mount/unmount rather than hide
// so the iframe costs nothing when narrow.
// The version rail (~7.5rem) shares the row, so it raises the bar when it is shown.
const PREVIEW_MIN_WIDTH = 900
const PREVIEW_MIN_WIDTH_WITH_RAIL = 1020
const { isPhone } = usePanelBehavior()
const panelRoot = ref<HTMLElement | null>(null)
const panelWidth = ref(0)
let panelObserver: ResizeObserver | null = null
onMounted(() => {
  if (!panelRoot.value || typeof ResizeObserver === 'undefined') return
  panelObserver = new ResizeObserver((entries) => {
    panelWidth.value = entries[0]?.contentRect.width ?? panelRoot.value?.clientWidth ?? 0
  })
  panelObserver.observe(panelRoot.value)
})
onBeforeUnmount(() => panelObserver?.disconnect())
const showPreview = computed(() =>
  tab.value === 'prompt'
  && !isPhone.value
  && panelWidth.value >= (showRail.value ? PREVIEW_MIN_WIDTH_WITH_RAIL : PREVIEW_MIN_WIDTH))
const previewCode = computed(() => selectedVersion.value?.code ?? '')

// Jump straight to the Links tab when the canvas requests a link to a target.
watch(
  () => props.linkTargetId,
  (id) => {
    if (id) tab.value = 'links'
  },
  { immediate: true }
)

// A brand-new widget has no generated code yet — most tabs wait for it (visibleEditorTabs).
const hasCode = computed(() => !!activeVersion.value)

/** The ACTIVE version's whole tree — what a Deploy ships. The Backend and Data tabs read
 *  this rather than the rail's reading head: moving the head changes what the editor
 *  looks at, never what runs. */
const activeFiles = computed(() => versionFiles(activeVersion.value))

/** An app widget: the active tree carries app.json + backend/index.js. Decides whether
 *  the Data tab exists (Backend is for every code widget: an app's deployment, or a
 *  browser-only widget's Public API — see BackendTab). */
const isApp = computed(() => isAppWidget(activeFiles.value))

/** A widget without a backend that still stores data: its Public API spec has records
 *  steps, so the Data tab shows those records (DataTab → ApiRecordsTab). */
const storesRecords = computed(() => specCollections(versions.record.value?.api).length > 0)

/** version id → ordinal, so the Backend tab can say "v3 deployed · v4 active". */
const ordinals = computed(() => {
  const map = versionOrdinals(versions.history.value, versions.record.value?.ancestry ?? [])
  return Object.fromEntries(map)
})

// The chat's draft, mirrored up so search-before-create can match existing
// widgets while the user is still typing their first prompt.
const promptDraft = ref('')

/** An existing widget was adopted as this one's first version: refresh the
 *  loaded code, rename the box, and flip to the rendered view. */
async function onAdopted(title: string) {
  emit('rename', title)
  await refresh()
  emit('generated', { savedVersion: true })
  view.set(props.widgetId, 'ui')
}

type PromptTabItem = {
  value: string
  label: string
  icon: string
  chip?: { show: boolean, color: 'error' }
}

/** Sentinel tab value: selecting it leaves the panel rather than switching tab. */
const WIDGET_TAB = '__widget__'

// "Widget" is the way back to the running view, and it sits IN the tab strip
// rather than beside it. It used to be a bare icon button next to the control,
// gated on `hasCode` — so from the Builder or the Code tab there was no visible
// route back, which is exactly what people got stuck on. As a tab it reads as a
// peer of Builder/Code, which is what it actually is.
//
// Selecting it doesn't change `tab`; it flips the widget's view mode, which
// unmounts this panel. `tab` therefore keeps its value for the next visit.
const tabItems = computed((): PromptTabItem[] => {
  // While the very first version is still being built there is no running widget to go
  // back to, so the Widget tab stays away until it lands. Which editor tabs show is
  // visibleEditorTabs' call — the footer's icon cluster reads the same rule.
  const firstBuild = generating.value && !hasCode.value
  // A conversation with no build yet (an interrupted first build, say): the Widget tab
  // would only lead to the starter screen. The preview beside the chat already says
  // the widget appears once built, so there is nowhere to go back to yet.
  const nothingToShow = !hasCode.value && generation.chatMessages.value.length > 0
  const ids = visibleEditorTabs({
    firstBuild,
    hasCode: hasCode.value,
    isApp: isApp.value,
    storesRecords: storesRecords.value,
    current: tab.value
  })
  return [
    ...(firstBuild || nothingToShow ? [] : [{ value: WIDGET_TAB, label: t('widget.tabs.widget'), icon: 'i-lucide-layout-dashboard' }]),
    ...ids.map((id): PromptTabItem => ({
      value: id,
      label: t(WIDGET_EDITOR_TAB_META[id].labelKey),
      icon: WIDGET_EDITOR_TAB_META[id].icon,
      ...(id === 'logs' ? { chip: { show: logErrorCount.value > 0, color: 'error' as const } } : {})
    }))
  ]
})

function onTabChange(value: string | null) {
  if (value === null) return
  if (value === WIDGET_TAB) {
    view.set(props.widgetId, 'ui')
    return
  }
  tab.value = value as WidgetEditorTab
}

const logErrorCount = computed(() => props.logs.filter((l) => l.level === 'error').length)

// The editor has unsaved changes vs. the active version's stored code.
const isModified = computed(() => versions.isModified(codeDraft.value))
// Unsaved edits to files other than the entry live in the Code tab; the version-switch
// guard has to count them too.
const fileEditsDirty = ref(false)
const hasUnsaved = computed(() => isModified.value || fileEditsDirty.value)

// ---- The commit rail, beside Chat / Wires / Code ---------------------------
// One instance, outside the tab transition, so switching those three tabs never
// tears the timeline down and remounts it. Logs is the only editor tab that does
// not ask "which build is this" — the rail hides there (`v-show`) without dying.
//
// A jump lands on the chat message that built a version, so jump targets only
// exist while the chat is mounted. The chat publishes them (and the walk-back)
// through its exposed handle; everywhere else a node click just moves the reading
// head. The widget on the canvas keeps running whatever it was running until the
// run prompt (WidgetsVersionRunPrompt) asks.
const chatRef = ref<{
  jumpToVersion: (versionId: string) => void
} | null>(null)
const chatJumpableIds = ref<string[]>([])

const railProps = computed(() => ({
  history: versions.history.value,
  ancestry: versions.record.value?.ancestry ?? [],
  lineage: versions.record.value?.lineage,
  activeVersionId: activeVersion.value?.id ?? null,
  selectedVersionId: selectedVersion.value?.id ?? null,
  jumpableIds: tab.value === 'prompt' ? chatJumpableIds.value : [],
  widgetId: props.widgetId
}))

/** Nothing committed and nothing inherited: no line to draw. */
const showRail = computed(() => railProps.value.history.length > 0 || railProps.value.ancestry.length > 0)

// Tell View the preview is on screen: a build that lands then stays here (the preview
// shows it) rather than flipping the box back to the running widget.
watch(showPreview, (on) => editorTabs.setPreviewing(props.widgetId, on), { immediate: true })
onBeforeUnmount(() => editorTabs.setPreviewing(props.widgetId, false))

/** "v3" for the version the preview runs — its badges say which build you are looking at. */
const previewOrdinal = computed(() => {
  const id = selectedVersion.value?.id
  const n = id ? ordinals.value[id] : undefined
  return n ? `v${n}` : ''
})

/** A rail click held back by "discard your unsaved edits?". */
const pendingVersionId = ref<string | null>(null)

/**
 * Move the reading head from the rail.
 *
 * Landing on another version reloads the editor onto it, which would throw away
 * typed-but-unsaved source without a word — cheap to ignore when the rail lived over
 * in the chat, not cheap at all now that it sits beside the editor. So the Code tab
 * asks first, and only when there is actually something to lose.
 */
/** An inherited commit, fetched from the widget's public history and selected. */
async function onRailFetch(commit: { lineageId: string; commitId: string }) {
  const { importCommit } = await import('~/composables/widgets/useRepoInstall')
  const version = await importCommit(props.widgetId, commit.lineageId, commit.commitId).catch((err: unknown) => {
    notify({ level: 'error', title: t('widget.version.fetchFailed'), description: err instanceof Error ? err.message : undefined, force: true })
    return null
  })
  if (!version) return
  await versions.refresh()
  onRailSelect(version.id)
}

function onRailSelect(versionId: string) {
  if (versionId === selectedVersion.value?.id) return
  if (tab.value === 'code' && hasUnsaved.value) {
    pendingVersionId.value = versionId
    return
  }
  versions.select(versionId)
}

function onDiscardConfirmed() {
  const id = pendingVersionId.value
  pendingVersionId.value = null
  if (id) versions.select(id)
}

function onRailJump(versionId: string) {
  chatRef.value?.jumpToVersion(versionId)
}

// Keep the code draft aligned with the persisted version when opening the Code tab
// or when codegen saves a new version from the Prompt tab (without clobbering edits).
watch(tab, async (current) => {
  if (current !== 'code') return
  const stored = await versions.refresh()
  if (!codeDraft.value || !versions.isModified(codeDraft.value)) {
    codeDraft.value = stored
  }
})

// The version on show changed — a build landed, or the rail moved the reading head.
// Either way the editor reloads onto it. Watching the SELECTED id (not the active
// one) is what makes a rail click in the Chat tab reach the Code tab at all.
watch(
  () => selectedVersion.value?.id,
  async (id, prev) => {
    if (id && id !== prev) codeDraft.value = await versions.refresh()
  }
)

// The Prompt tab NO LONGER yanks the user over to Code when source starts
// streaming: the composer itself grows into a live code stage (WidgetsCodeStream),
// so the build is visible right where the conversation is. The tab switch used to
// be the only way to see the code arrive, and it cost the user their place in the
// thread every single build.

async function refresh() {
  codeDraft.value = await versions.refresh()
}

onMounted(() => {
  refresh()
  ensureLoaded()
})

async function onSaveCode(edits: Record<string, string> = {}) {
  const result = await versions.saveCode(codeDraft.value, { edits })
  if (!result) return
  if (!result.savedVersion) {
    notify({ level: 'error', title: t('widget.code.saveFailed'), description: result.error, force: true })
    return
  }
  codeDraft.value = activeVersion.value?.code ?? ''
  emit('generated', { savedVersion: result.savedVersion })
}

async function onUpdateCurrent(edits: Record<string, string> = {}) {
  const result = await versions.updateCurrent(codeDraft.value, edits)
  if (!result) return
  if (!result.savedVersion) {
    notify({ level: 'error', title: t('widget.code.saveFailed'), description: result.error, force: true })
    return
  }
  codeDraft.value = activeVersion.value?.code ?? ''
  emit('generated', { savedVersion: result.savedVersion })
}

function onCancelCode() {
  codeDraft.value = activeVersion.value?.code ?? ''
}

// ---- Uploading files into the repo ----------------------------------------
// The Code tab reads the files; the commit belongs here, beside the other version
// actions, for the same reason save/updateCurrent do: one component owns what writes a
// version, so a hand-added file lands on the rail exactly like a hand-edited module.
const uploading = ref(false)

// The widget's uploaded FILES (images, video, PDF, Word, Excel): added, edited or removed
// from the Code tab. Same tail as a code upload — the new version is the active one, so
// the widget on the canvas reloads.
async function onCommitAssets(change: AssetChange): Promise<string | null> {
  const result = await versions.commitAssets(change)
  if (!result.versionId) return result.error ?? t('widget.code.uploadFailed')
  codeDraft.value = await versions.refresh()
  emit('generated', { savedVersion: true })
  return null
}

/** The Docs tab's Save: one version holding the edited pages and the files they embed. */
async function onSaveDocs(change: DocsChange): Promise<string | null> {
  const result = await versions.saveDocs(change)
  if (!result.savedVersion) return result.error ?? t('widget.docs.editor.saveFailed')
  codeDraft.value = await versions.refresh()
  emit('generated', { savedVersion: true })
  return null
}

async function onEditFiles(change: FileOpsChange): Promise<{ error?: string; landed?: Record<string, string> }> {
  const result = await versions.editFiles(codeDraft.value, change)
  if (!result.savedVersion) return { error: result.error ?? t('widget.code.saveFailed') }
  codeDraft.value = await versions.refresh()
  emit('generated', { savedVersion: true })
  return { landed: result.landed }
}

async function onUploadFiles(uploads: UploadedFile[]) {
  if (uploading.value) return
  uploading.value = true
  try {
    const plan = await versions.addFiles(uploads)
    if (!plan.savedVersion) {
      notify({ level: 'error', title: t('widget.code.uploadFailed'), description: plan.error ?? undefined, force: true })
      return
    }
    // The upload committed a version, which makes it the active one — so the widget on the
    // canvas has to reload, exactly as it does after a save. Without `savedVersion` the
    // host would leave the old build running against the new files.
    codeDraft.value = await versions.refresh()
    emit('generated', { savedVersion: true })
    notify({
      level: 'success',
      title: t('widget.code.uploadDone'),
      description: describeUpload(plan),
      record: false,
      force: true
    })
  } finally {
    uploading.value = false
  }
}
</script>

<template>
  <!-- Two elements on purpose: the outer one is the size CONTAINER (an element cannot
       answer its own container query, so the chrome that shrinks has to be inside
       it), the inner one is the panel. -->
  <div ref="panelRoot" class="widget-panel h-full min-h-0">
    <div class="widget-panel-inner flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2 text-sm">
      <!-- Widget | Builder | Code | Links | Logs — one control, so the way back
           to the running widget is always visible and never hidden behind a
           hover state or a `hasCode` gate. The track is a pill (same radius as
           the chips inside it) with the accent stroke all the way around.
           Not when the box's footer carries the same tabs: it is pinned under this
           panel while it is open, "Show widget" included. -->
      <div v-if="!footerTabs" class="widget-editor-tabs flex shrink-0 items-center gap-1">
        <UiSegmentedControl
          fill
          pill
          class="min-w-0 flex-1"
          :model-value="tab"
          :items="tabItems"
          @update:model-value="onTabChange"
        />
      </div>

      <!-- Reading an older commit. One line, only when it is true, and it carries the
           way out — without it the Code tab shows source that does not match the widget
           on the canvas and nothing on screen says so. -->
      <div v-if="readingOlder" class="version-note shrink-0">
        <UIcon name="i-lucide-history" class="size-3 shrink-0" />
        <span class="min-w-0 flex-1 truncate">
          {{ selectedOrdinal === null
            ? t('widget.version.readingOlderUnknown')
            : t('widget.version.readingOlder', { n: selectedOrdinal }) }}
        </span>
        <UButton
          size="3xs"
          color="neutral"
          variant="ghost"
          :label="t('widget.version.showLatest')"
          @click="versions.select(null)"
        />
      </div>

      <!-- Tab body + the shared commit rail. The rail is a SIBLING of the
           transition so Chat / Wires / Code can cross-fade without taking the
           timeline with them. -->
      <div class="tab-row flex min-h-0 flex-1 gap-1 overflow-hidden">
        <div class="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <Transition name="widget-panel-tab" mode="out-in">
            <div :key="tab" class="flex h-full min-h-0 flex-col overflow-hidden">
              <!-- Prompt tab -->
              <div v-if="tab === 'prompt'" class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                <!-- Keyless / unsigned nudge: private/BYOK needs a local Anthropic key, or
                     platform mode needs sign-in for credits. Offer both paths instead of a
                     dead-end. -->
                <WidgetsAiGateBanner v-if="needsAiGate" />

                <!-- Search before you create: while the first prompt is being typed
                     (no code yet), matching widgets from the library/marketplace
                     offer one-click reuse; the AI below stays the fallback. -->
                <WidgetsExistingMatches
                  v-if="!hasCode"
                  :widget-id="widgetId"
                  :query="promptDraft"
                  @adopted="onAdopted"
                />

                <!-- Agentic, connection-aware chat: asks clarifying questions, shows live
                     activity, builds the widget via write_widget (each build = a new version).
                     Disabled (thread stays visible) until the user has a key / session.
                     Its own rail is hidden — the panel owns the one instance that stays
                     put across these tabs. -->
                <WidgetsPromptChat
                  ref="chatRef"
                  hide-rail
                  :widget-id="widgetId"
                  :widget-title="widgetTitle"
                  :disabled="needsAiGate"
                  class="min-h-0 flex-1"
                  @rename="emit('rename', $event)"
                  @update:draft="promptDraft = $event"
                  @update:jumpable-ids="chatJumpableIds = $event"
                />
              </div>

              <!-- Code tab. The source on show belongs to a commit; the rail beside
                   this row (not inside this pane) is how you change which one. -->
              <div v-else-if="tab === 'code'" class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <CodeTab
                  v-model="codeDraft"
                  :active-version="selectedVersion"
                  :is-modified="isModified"
                  :generating="generating"
                  :streamed-code="streamedCode"
                  :read-only="versions.readOnly.value"
                  :widget-title="widgetTitle"
                  :uploading="uploading"
                  :commit-assets="onCommitAssets"
                  :edit-files="onEditFiles"
                  @dirty="fileEditsDirty = $event"
                  @save="onSaveCode"
                  @update-current="onUpdateCurrent"
                  @cancel="onCancelCode"
                  @upload="onUploadFiles"
                />
              </div>

              <!-- Docs tab — the README and docs/*.md of the version the rail is
                   pointing at, under the widget's face (picture, title, icon). Written
                   by a build or by hand (Edit), saved as one version. -->
              <div v-else-if="tab === 'docs'" class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <WidgetsDocsTab
                  :widget-id="widgetId"
                  :files="selectedFiles"
                  :title="widgetTitle"
                  :version="selectedVersion ?? null"
                  :ordinal="selectedOrdinal"
                  :running="!readingOlder"
                  :read-only="versions.readOnly.value"
                  :save-docs="onSaveDocs"
                  @rename="emit('rename', $event)"
                />
              </div>

              <!-- Links (Wires) tab — same reading head: the wiring shown is the
                   wiring of the version the rail is pointing at. -->
              <div v-else-if="tab === 'links'" class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <LinksTab
                  :widget-id="widgetId"
                  :widget-title="widgetTitle"
                  :prefill-target-id="linkTargetId"
                  :version-code="scannedCode"
                  @consumed="emit('linkConsumed')"
                />
              </div>

              <!-- Logs tab. No min-height: in a box only a few rows tall, a 10rem floor
                   made the log taller than the panel and pushed the tabs off screen. -->
              <div v-else-if="tab === 'logs'" class="min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
                <WidgetsLogsTab
                  :entries="logs"
                  :widget-id="widgetId"
                  :widget-title="widgetTitle"
                  :version-id="selectedVersion?.id ?? null"
                  @clear="emit('clearLogs')"
                />
              </div>

              <!-- Backend tab: an app widget's deployment (jobs, runs, routes, secrets,
                   members), or a browser-only widget's Public API. Reads the ACTIVE tree
                   (what deploys) and the record's declarative spec; needs no running frame. -->
              <!-- Backend / Data on a widget with nothing built yet: say so rather than spin. -->
              <div v-else-if="(tab === 'backend' || tab === 'data' || tab === 'agents') && versions.loaded.value && !activeVersion" class="flex min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
                <WidgetsAppEmptyState
                  icon="i-lucide-hammer"
                  :title="t('widget.tabs.noBuildTitle')"
                  :description="t('widget.tabs.noBuildBody')"
                >
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-message-square" :label="t('widget.tabs.prompt')" @click="tab = 'prompt'" />
                </WidgetsAppEmptyState>
              </div>
              <!-- Agents tab: the declared agents (app.json `agents`), their memory and runs,
                   and the widget's auto-trade consent. -->
              <div v-else-if="tab === 'agents'" class="min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
                <!-- Lazy: its code (and the agents' run timeline) loads when the tab opens,
                     not with every widget on the first visit. -->
                <LazyWidgetsAppAgentsTab
                  :widget-id="widgetId"
                  :files="activeFiles"
                  :lineage-id="versions.record.value?.lineage?.id"
                  @chat="tab = 'prompt'"
                />
              </div>
              <div v-else-if="tab === 'backend'" class="min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
                <WidgetsBackendTab
                  :widget-id="widgetId"
                  :widget-title="widgetTitle"
                  :files="activeFiles"
                  :loading="!versions.loaded.value"
                  :has-api-spec="!!versions.record.value?.api"
                  :lineage-id="versions.record.value?.lineage?.id"
                  :lineage="versions.record.value?.lineage"
                  :installed="!!versions.record.value?.origin"
                  :active-version-id="activeVersion?.id ?? null"
                  :ordinals="ordinals"
                />
              </div>

              <!-- Data tab: an app's collections (widget_app_rows), or the records a
                   backend-less widget's Public API stores (widget_api_records). -->
              <div v-else-if="tab === 'data'" class="min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
                <WidgetsDataTab
                  :widget-id="widgetId"
                  :files="activeFiles"
                  :loading="!versions.loaded.value"
                  :lineage-id="versions.record.value?.lineage?.id"
                  :lineage="versions.record.value?.lineage"
                  :api-spec="versions.record.value?.api"
                />
              </div>

              <!-- Stats tab: live resource monitor. Runs the widget itself as a
                   small preview (the canvas iframe is unmounted while this panel
                   is open — there would be nothing to measure otherwise). -->
              <div v-else class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <WidgetsStatsTab
                  :widget-id="widgetId"
                  :widget-title="widgetTitle"
                  :lineage-id="versions.record.value?.lineage?.id ?? null"
                  :is-app="isApp"
                  :has-api="!!versions.record.value?.api?.controllers?.some((c) => c.endpoints?.length)"
                  @log="emit('log', $event)"
                />
              </div>
            </div>
          </Transition>
        </div>
        <div v-if="showPreview" class="preview-pane relative min-h-0 w-[clamp(320px,45%,640px)] shrink-0 overflow-hidden rounded-lg border border-default bg-default">
          <!-- Runs the version the rail points at; a landing build moves the rail to the new
               head and the key remounts it. Never the half-streamed code: partial JS throws. -->
          <WidgetsRuntime
            v-if="previewCode"
            :key="selectedVersion?.id"
            class="transition-opacity"
            :class="generating ? 'opacity-60' : ''"
            :code="previewCode"
            :files="selectedFiles"
            :widget-id="widgetId"
            :title="widgetTitle"
            @log="emit('log', $event)"
          />
          <div v-else class="flex h-full items-center justify-center px-4 text-center text-xs text-dimmed">
            {{ t('widget.livePreview.empty') }}
          </div>
          <div v-if="generating" class="pointer-events-none absolute right-2 top-2 rounded-full bg-default/80 px-2 py-0.5 text-[10px] font-medium text-muted backdrop-blur">
            {{ previewCode && previewOrdinal ? t('widget.livePreview.buildingFrom', { version: previewOrdinal }) : t('widget.livePreview.building') }}
          </div>
          <div v-else-if="readingOlder && previewOrdinal" class="pointer-events-none absolute right-2 top-2 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-medium text-warning backdrop-blur">
            {{ t('widget.livePreview.viewing', { version: previewOrdinal }) }}
          </div>
        </div>

        <WidgetsVersionRail
          v-if="showRail"
          v-show="tab !== 'logs' && tab !== 'stats' && tab !== 'backend' && tab !== 'data'"
          v-bind="railProps"
          @select="onRailSelect"
          @jump="onRailJump"
          @fetch="onRailFetch"
        />
      </div>
    </div>

    <!-- Opening another commit reloads the editor onto it. Say so before the draft
         goes, rather than after. -->
    <UiConfirmModal
      :open="pendingVersionId !== null"
      :title="t('widget.version.discardTitle')"
      :description="t('widget.version.discardBody')"
      :confirm-label="t('widget.version.discardConfirm')"
      :cancel-label="t('widget.version.discardCancel')"
      confirm-color="warning"
      confirm-icon="i-lucide-history"
      @update:open="(open: boolean) => { if (!open) pendingVersionId = null }"
      @confirm="onDiscardConfirmed"
    />
  </div>
</template>

<style scoped>
.widget-editor-tabs {
  overflow: hidden;
  border-radius: 9999px;
  border: 1px solid var(--ui-primary);
  box-shadow: var(--nexow-chrome-rule-glow);
  padding: 0.125rem 0.25rem;
}

.version-note {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  border-radius: 0.375rem;
  border: 1px solid color-mix(in oklch, var(--ui-warning) 35%, transparent);
  background: color-mix(in oklch, var(--ui-warning) 10%, transparent);
  padding: 0.15rem 0.15rem 0.15rem 0.45rem;
  font-size: 11px;
  color: var(--ui-text-muted);
}

/* The tab body beside the rail. Named `widget-chat` on purpose: that is the container
   WidgetsVersionRail's own responsive rules query, and what they are really asking is
   "how much room does the content beside me have" — which is as true of the code
   editor as it is of the conversation. Without a container of that name the rail would
   keep its full 7.5rem in a box dragged down to a column. */
.tab-row {
  container: widget-chat / inline-size;
}

/* The panel is sized by the widget box around it, which the user drags — so its own
   chrome is keyed to how much room it actually got, not to the viewport. */
.widget-panel {
  container: widget-panel / inline-size;
}

/* Narrow box: the padding and the gaps are the first thing to give, so the content
   keeps its width. The tabs handle themselves (UiSegmentedControl drops to icons
   with tooltips once the labels stop fitting). */
@container widget-panel (max-width: 20rem) {
  .widget-panel-inner {
    gap: 0.25rem;
    padding: 0.25rem;
  }
}

.widget-panel-tab-enter-active,
.widget-panel-tab-leave-active {
  transition:
    opacity 0.22s ease,
    transform 0.22s ease;
}

.widget-panel-tab-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.widget-panel-tab-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .widget-panel-tab-enter-active,
  .widget-panel-tab-leave-active {
    transition: none;
  }

  .widget-panel-tab-enter-from,
  .widget-panel-tab-leave-to {
    opacity: 1;
    transform: none;
  }
}
</style>
