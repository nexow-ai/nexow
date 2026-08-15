<script setup lang="ts">
// A bot's Code tab — the same surface a widget's has: a file explorer, a real editor, and
// save actions that commit a version.
//
// What is being edited is `bot.json`, the bot's source document (see ~/bots/source), and
// that is not a workaround for the lack of a code file — it IS the bot. Every executable
// decision a bot makes lives in this document: which processor runs, over what data, with
// what params, on what cadence, and where its signals go. A user who edits it by hand has
// exactly the authority a widget author has over their module, which is the point.
//
// The one thing this tab has that a widget's does not is the VALIDATION STRIP. A widget's
// editor can let you save anything — a broken module fails visibly in a tile you are
// looking at. A bot runs unattended in the cloud, so a configuration that cannot run must
// be refused at the keyboard, not discovered in a run log tomorrow. `parseBotDoc` is the
// same check the server makes, so what this strip says is what the executor would say.
import { BOT_ENTRY_PATH, parseBotDoc } from '~/bots/source'
import type { WidgetFile } from '~/widgets/files'

const props = withDefaults(
  defineProps<{
    /** The live editor draft (two-way bound back to the host). */
    modelValue: string
    /** The running document's text — what "modified" is measured against. */
    activeCode: string
    isModified: boolean
    saving?: boolean
    /** A write that failed (permission, network), as opposed to a document that is invalid. */
    saveError?: string | null
  }>(),
  { saving: false, saveError: null }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** Commit the draft as a new version and make it the running configuration. */
  save: []
  /** Discard the draft and go back to what is running. */
  cancel: []
  /** Reformat the draft to the canonical document text. */
  format: []
}>()

const { t } = useI18n({ useScope: 'global' })

// One file, but a tree all the same — for exactly the reason the widget explorer shows one
// row for a single-module widget: the shape of the thing is a repo, and a pane that appears
// only once a second file exists is a mode nobody finds.
const files = computed<WidgetFile[]>(() => [{ path: BOT_ENTRY_PATH, code: props.modelValue }])
const activePath = ref(BOT_ENTRY_PATH)
const dirtyPaths = computed(() => (props.isModified ? [BOT_ENTRY_PATH] : []))

/** Live validation of the draft. Runs on every keystroke, which is affordable: a bot
 *  document is a few hundred bytes and `parseBotDoc` is pure. */
const check = computed(() => parseBotDoc(props.modelValue))
const valid = computed(() => check.value.ok)
const problem = computed(() => (check.value.ok ? null : check.value.error))

// --- explorer width (mirrors CodeTab's local pointer-drag handle) ---------------
// Deliberately not PanelResizeHandle: that is bound to the global right-edge panel widths
// (usePanelBehavior) — wrong axis, wrong scope.
const EXPLORER_MIN = 120
const EXPLORER_MAX = 320
const explorerWidth = useState('nexow-bot-explorer-w', () => 156)
const explorerCollapsed = useState('nexow-bot-explorer-collapsed', () => false)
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
  // rAF-coalesced: one reflow per frame is plenty and the grid reflow is not free.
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
</script>

<template>
  <div class="bot-code-tab flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden">
    <div class="flex min-h-0 flex-1 gap-0 overflow-hidden">
      <!-- One element owns the width so collapse/expand is a single transition rather than
           a swap between two boxes (which reads as a jump, not a slide). -->
      <div
        class="bot-code-explorer shrink-0 overflow-hidden"
        :class="resizing ? '' : 'bot-code-explorer-animated'"
        :style="{ width: explorerCollapsed ? '1.75rem' : `${explorerWidth}px` }"
      >
        <button
          v-if="explorerCollapsed"
          type="button"
          class="flex size-7 items-center justify-center rounded text-dimmed transition-colors hover:bg-elevated hover:text-muted"
          :title="t('widget.code.showFiles')"
          :aria-label="t('widget.code.showFiles')"
          @click="explorerCollapsed = false"
        >
          <UIcon name="i-lucide-folder-tree" class="size-3.5" />
        </button>
        <CodeFileTree
          v-else
          v-model="activePath"
          :files="files"
          :dirty-paths="dirtyPaths"
          @collapse="explorerCollapsed = true"
        />
      </div>
      <div
        v-if="!explorerCollapsed"
        class="group relative w-1.5 shrink-0 cursor-col-resize"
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

      <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
        <LazyCodeEditor
          :model-value="modelValue"
          @update:model-value="emit('update:modelValue', $event)"
        />

        <!-- Why this draft cannot be committed. Shown for the DRAFT, not only on save, so
             a mistyped param is visible while it is still fresh in mind. -->
        <p
          v-if="problem"
          data-bot-code-problem
          class="flex shrink-0 items-start gap-1.5 rounded-lg border border-error/40 bg-error/5 p-2 text-[11px] leading-4 text-error"
        >
          <UIcon name="i-lucide-alert-triangle" class="mt-px size-3.5 shrink-0" />
          <span class="min-w-0 break-words">{{ problem }}</span>
        </p>
        <p
          v-else-if="saveError"
          class="flex shrink-0 items-start gap-1.5 rounded-lg border border-error/40 bg-error/5 p-2 text-[11px] leading-4 text-error"
        >
          <UIcon name="i-lucide-cloud-off" class="mt-px size-3.5 shrink-0" />
          <span class="min-w-0 break-words">{{ saveError }}</span>
        </p>
        <p
          v-else-if="!isModified"
          class="flex shrink-0 items-start gap-1.5 rounded-lg border border-default p-2 text-[11px] leading-4 text-muted"
        >
          <UIcon name="i-lucide-check-circle" class="mt-px size-3.5 shrink-0" />
          {{ t('bots.code.upToDate') }}
        </p>

        <div v-if="isModified" class="flex shrink-0 flex-wrap items-center gap-2">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :label="t('widget.code.cancel')"
            :disabled="saving"
            @click="emit('cancel')"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-align-left"
            :label="t('bots.code.format')"
            :disabled="!valid || saving"
            @click="emit('format')"
          />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-save"
            :label="t('bots.code.commit')"
            :disabled="!valid || saving"
            :loading="saving"
            @click="emit('save')"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Never wider than half the panel: on a narrow side panel a fixed pane would leave the
   editor a sliver, and the reader would have to drag the handle before they could read
   their own bot. */
.bot-code-explorer {
  max-width: 50%;
}
/* Animated only when NOT dragging: transitioning width during a pointer-driven resize
   makes the handle lag the cursor. */
.bot-code-explorer-animated {
  transition: width 180ms cubic-bezier(0.4, 0, 0.2, 1);
}
@media (prefers-reduced-motion: reduce) {
  .bot-code-explorer-animated {
    transition: none;
  }
}
</style>
