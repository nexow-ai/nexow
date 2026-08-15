<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { ENTRY_PATH, versionFiles } from '~/widgets/files'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

// Code tab body: file explorer, native editor and save actions. The editor is always shown
// (no separate read-only view) so scroll, selection, and editing stay predictable.
// `modelValue` is the live editor draft (two-way bound back to the host); the
// host still owns the draft + the version actions and just wires `save`/
// `updateCurrent` to its composable.
//
// The explorer is shown for EVERY widget, single-file ones included — a widget is a repo,
// and hiding the pane until a second file appeared would make that a mode nobody finds.
// For the legacy widgets that are still the norm it lists one row, `index.js`, and editing
// behaves exactly as it did before the pane existed.
const props = withDefaults(
  defineProps<{
    modelValue: string
    activeVersion: WidgetVersion | null
    isModified: boolean
    /** True while codegen is streaming — show a live preview instead of the editor. */
    generating?: boolean
    /** Incremental module source as write_widget streams in. */
    streamedCode?: string
    /**
     * This copy came from a version published COMPILED, so it may be read and run but
     * not changed (see ~/widgets/compiled).
     *
     * The save actions are hidden rather than shown-and-disabled, and a line says why:
     * the store refuses these writes anyway, so leaving the buttons up would offer an
     * action that silently does nothing — the worst of the three options.
     */
    readOnly?: boolean
  }>(),
  { generating: false, streamedCode: '', readOnly: false }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  save: []
  updateCurrent: []
  /** Discard unsaved edits and restore the active version's code. */
  cancel: []
}>()

const { t } = useI18n({ useScope: 'global' })

// The tree the explorer lists. `versionFiles` is total: a pre-repo version reads as exactly
// one `index.js`, so this never has to branch on which shape the version was stored in.
//
// The ENTRY's source comes from `modelValue` rather than the stored version, so the row the
// reader is editing reflects their unsaved draft (its size, and the dirty dot).
const files = computed(() => {
  const stored = versionFiles(props.activeVersion)
  return stored.map((f) => (f.path === ENTRY_PATH ? { ...f, code: props.modelValue } : f))
})

const activePath = ref(ENTRY_PATH)
// A file can vanish under the selection when the active version changes (restore, or an
// agent deleting one). Fall back to the entry rather than leaving the editor on a path
// that no longer exists.
watch(files, (next) => {
  if (!next.some((f) => f.path === activePath.value)) activePath.value = ENTRY_PATH
})

const isEntryActive = computed(() => activePath.value === ENTRY_PATH)
const activeFileCode = computed(
  () => files.value.find((f) => f.path === activePath.value)?.code ?? ''
)

// Only the entry file is writable today: the storage layer still commits ONE string per
// version (see ~/widgets/files — `files` has no writer yet). Rather than accept keystrokes
// into a buffer that `save` would silently drop, a non-entry file is shown read-only and
// says so. No widget can currently reach this state; it exists so that one arriving from a
// future artifact degrades honestly instead of eating edits.
const editorReadOnly = computed(() => props.readOnly || !isEntryActive.value)

const dirtyPaths = computed(() => (props.isModified ? [ENTRY_PATH] : []))

// Brand-new widget: show the starter skeleton in the editor without pushing it into
// the parent draft until the user actually edits (keeps isModified false).
const starterDoc = computed(() =>
  !props.activeVersion && !props.modelValue.trim() ? WIDGET_STARTER_TEMPLATE : undefined
)

// While a rebuild is in flight the stream buffer is cleared first — keep the current
// version on screen until the first new line lands, instead of flashing "// Generating…".
const currentCode = computed(
  () => props.modelValue || props.activeVersion?.code || ''
)
const previewCode = computed(() => props.streamedCode || currentCode.value)
const waitingForFirstCode = computed(
  () => props.generating && !props.streamedCode.trim() && !currentCode.value.trim()
)

// --- Explorer width ---------------------------------------------------------
// Deliberately NOT PanelResizeHandle: that one is bound to usePanelBehavior's global
// right-edge panel widths (sessionStorage `nexow-panels-width`) — wrong axis, wrong scope.
// This mirrors PromptChat's local pointer-drag handle instead.
const EXPLORER_MIN = 120
const EXPLORER_MAX = 320
const explorerWidth = useState('nexow-code-explorer-w', () => 176)
const resizing = ref(false)
let startX = 0
let startW = 0
let frame = 0

function onHandleDown(e: PointerEvent) {
  resizing.value = true
  startX = e.clientX
  startW = explorerWidth.value
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function onHandleMove(e: PointerEvent) {
  if (!resizing.value) return
  const x = e.clientX
  // rAF-coalesced: a pointermove per frame is plenty and the grid reflow is not free.
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    explorerWidth.value = Math.min(EXPLORER_MAX, Math.max(EXPLORER_MIN, startW + (x - startX)))
  })
}
function onHandleUp(e: PointerEvent) {
  resizing.value = false
  ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
}
function onHandleKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 16
  if (e.key === 'ArrowLeft') explorerWidth.value = Math.max(EXPLORER_MIN, explorerWidth.value - step)
  else if (e.key === 'ArrowRight') explorerWidth.value = Math.min(EXPLORER_MAX, explorerWidth.value + step)
  else return
  e.preventDefault()
}

onBeforeUnmount(() => {
  if (frame) cancelAnimationFrame(frame)
})

// Narrow container (a widget box a few columns wide): the tree costs more horizontal room
// than it earns, so it collapses to a one-row switcher in the header. Container query, per
// the convention the rest of the panel already follows.
const fileMenuItems = computed(() =>
  files.value.map((f) => [{
    label: f.path,
    icon: f.path === activePath.value ? 'i-lucide-check' : undefined,
    onSelect: () => { activePath.value = f.path }
  }])
)
</script>

<template>
  <div class="code-tab flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden">
    <!-- Narrow-container file switcher; the tree pane replaces it above 30rem. -->
    <div class="code-tab-switcher shrink-0 items-center gap-1.5">
      <UDropdownMenu :items="fileMenuItems" :ui="{ content: 'w-56' }">
        <UButton
          size="3xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-folder-tree"
          trailing-icon="i-lucide-chevron-down"
          :label="activePath"
          :ui="{ label: 'truncate' }"
        />
      </UDropdownMenu>
      <span class="text-[10px] text-dimmed tabular-nums">{{ files.length }}</span>
    </div>

    <div class="code-tab-body flex min-h-0 flex-1 gap-0 overflow-hidden">
      <CodeFileTree
        v-if="!generating"
        v-model="activePath"
        class="code-tab-explorer shrink-0"
        :style="{ width: `${explorerWidth}px` }"
        :files="files"
        :dirty-paths="dirtyPaths"
      />
      <div
        v-if="!generating"
        class="code-tab-handle group relative w-1.5 shrink-0 cursor-col-resize"
        role="separator"
        aria-orientation="vertical"
        tabindex="0"
        :aria-label="t('widget.code.resizeExplorer')"
        @pointerdown="onHandleDown"
        @pointermove="onHandleMove"
        @pointerup="onHandleUp"
        @pointercancel="onHandleUp"
        @keydown="onHandleKey"
      >
        <span
          class="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-default/60 transition-colors group-hover:bg-primary/60"
          :class="resizing ? 'bg-primary/60' : ''"
        />
      </div>

      <div class="flex min-w-0 min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <!-- Live stream while codegen is in flight (write_widget tool input). -->
        <div v-if="generating" class="min-h-0 flex-1 overflow-auto">
          <CodeStreamWaitingAscii v-if="waitingForFirstCode" />
          <CodeBlock v-else :code="previewCode" />
        </div>
        <div v-else-if="editorReadOnly && !isEntryActive" class="min-h-0 flex-1 overflow-auto">
          <CodeBlock :code="activeFileCode" />
        </div>
        <LazyCodeEditor
          v-else
          :model-value="modelValue"
          :initial-doc="starterDoc"
          @update:model-value="emit('update:modelValue', $event)"
        />

        <p
          v-if="!generating && !isEntryActive"
          class="flex shrink-0 items-start gap-1.5 rounded-lg border border-default p-2 text-[11px] leading-4 text-muted"
        >
          <UIcon name="i-lucide-eye" class="mt-px size-3.5 shrink-0" />
          {{ t('widget.code.onlyEntryEditable', { entry: ENTRY_PATH }) }}
        </p>
        <p
          v-else-if="readOnly"
          class="flex shrink-0 items-start gap-1.5 rounded-lg border border-default p-2 text-[11px] leading-4 text-muted"
        >
          <UIcon name="i-lucide-package" class="mt-px size-3.5 shrink-0" />
          {{ t('widget.code.compiledReadOnly') }}
        </p>
        <div v-else-if="!generating && isModified" class="flex shrink-0 items-center gap-2">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :label="t('widget.code.cancel')"
            @click="emit('cancel')"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-lucide-pencil-line"
            :label="t('widget.code.updateCurrentVersion')"
            :disabled="!activeVersion || !modelValue.trim()"
            @click="emit('updateCurrent')"
          />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-save"
            :label="t('widget.code.saveAsNewVersion')"
            :disabled="!modelValue.trim()"
            @click="emit('save')"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.code-tab {
  container: code-tab / inline-size;
}
/* Wide enough for a tree: show the pane, hide the header switcher. */
.code-tab-switcher {
  display: none;
}
@container code-tab (max-width: 30rem) {
  .code-tab-switcher {
    display: flex;
  }
  .code-tab-explorer,
  .code-tab-handle {
    display: none;
  }
}
</style>
