<script setup lang="ts">
// The Docs tab — a widget's README and `docs/*.md`, rendered.
//
// It sits BEFORE Code in the strip on purpose: the README is what a widget says about
// itself, and it is the cheapest way to find out what a build actually does without
// reading the module. For a widget you installed, forked, or wrote three weeks ago it is
// the only such way.
//
// Docs are written by the builder (the chat directive requires a README on every build), and
// by hand: Edit opens a rich editor over the same markdown (docs/Editor), with pictures,
// videos and mermaid diagrams, and Save commits ONE version like any other edit — through the
// panel's saveDocs, on the version being read. A compiled copy has no Edit.
//
// The top is the widget's face (docs/Hero): the picture of the version being read, and the
// widget's title and icon — both editable here, since the docs are where a widget is named
// and described.
//
// The empty state's "Create docs" button is that first path without leaving this tab: it
// fires the SAME useWidgetChat().send() the Prompt tab uses, with a docs-only prompt, and
// stays here with a loader while the turn runs (including a detached background job).
//
// Like Code and Wires, it renders the version the RAIL is pointing at — the docs shown are
// the docs of the build being read, not of the build that happens to be running.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { CREATE_DOCS_PROMPT, docFiles, strayDocFiles, README_PATH } from '~/widgets/docs'
import { useWidgetChat } from '~/composables/widgets/useWidgetChat'
import { ENTRY_PATH, type WidgetFile } from '~/widgets/files'
import type { WidgetVersion } from '~/widgets/db'
import type { DocsChange } from '~/widgets/docsEdit'

const QUOTE_MS = 3_200

const props = defineProps<{
  widgetId: string
  /** The selected version's whole tree. */
  files: WidgetFile[]
  /** The widget's name, shown (and renamed) in the header. */
  title?: string
  /** The version the rail points at, and its `n`. */
  version?: WidgetVersion | null
  ordinal?: number | null
  /** The widget is running the version being read. */
  running?: boolean
  /** A compiled copy: its files cannot change, so there is no Edit. */
  readOnly?: boolean
  /** Commit an edit (the panel's saveDocs); resolves to an error, or null when saved. */
  saveDocs?: (change: DocsChange) => Promise<string | null>
}>()

const emit = defineEmits<{ rename: [title: string] }>()

const { t, tm, rt } = useI18n({ useScope: 'global' })
const chat = useWidgetChat(() => props.widgetId)

/** README first, then `docs/**`, then strays (rendered by docs/Viewer). */
const docs = computed(() => [...docFiles(props.files), ...strayDocFiles(props.files)])

/** The page being read — shared by the viewer and the editor, so Edit opens on it. */
const activePath = ref<string>(README_PATH)

// ---- Editing --------------------------------------------------------------------------------
const editing = ref(false)
/** Docs need a build to describe (a version with code); a compiled copy cannot change. */
const canEdit = computed(() =>
  !!props.saveDocs && !props.readOnly && !!props.files.find((f) => f.path === ENTRY_PATH)?.code.trim()
)
// The rail moved to another version mid-edit: the draft was of the old one — leave the editor
// rather than save it onto a different base.
watch(() => props.version?.id, () => { editing.value = false })

function startEditing(): void {
  if (canEdit.value) editing.value = true
}
function onEditDone(path: string): void {
  editing.value = false
  activePath.value = path
}

// True from the click until send() settles, so the loader appears before `generating`
// flips (refresh / compact / collab claim all run first). After that the shared
// sending / background-build flags own the spinner — including a turn started in Chat.
const starting = ref(false)
const attempted = ref(false)
const busy = computed(() => starting.value || chat.sending.value || chat.backgroundBuilding.value)
const failed = computed(() => attempted.value && !busy.value && !!chat.error.value)

const quoteIndex = ref(0)
const quotes = computed(() => {
  const raw = tm('widget.docs.waitingQuotes') as unknown
  if (!Array.isArray(raw) || raw.length === 0) return []
  return (raw as unknown[]).map((entry) => (
    typeof entry === 'string' ? entry : rt(entry as never)
  ))
})
const quote = computed(() => quotes.value[quoteIndex.value % Math.max(quotes.value.length, 1)] ?? '')

let quoteTimer: ReturnType<typeof setInterval> | null = null
watch(busy, (on) => {
  if (quoteTimer) {
    clearInterval(quoteTimer)
    quoteTimer = null
  }
  if (!on || quotes.value.length < 2) return
  quoteIndex.value = 0
  quoteTimer = setInterval(() => {
    quoteIndex.value += 1
  }, QUOTE_MS)
}, { immediate: true })
onBeforeUnmount(() => {
  if (quoteTimer) clearInterval(quoteTimer)
})

async function createDocs(): Promise<void> {
  if (busy.value) return
  attempted.value = true
  starting.value = true
  try {
    await chat.send(CREATE_DOCS_PROMPT)
  } finally {
    starting.value = false
  }
}
</script>

<template>
  <div class="docs-tab flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
    <WidgetsDocsHero
      v-if="title !== undefined && !editing"
      :widget-id="widgetId"
      :title="title"
      :version="version ?? null"
      :ordinal="ordinal ?? null"
      :running="running ?? true"
      @rename="(v: string) => emit('rename', v)"
    />

    <!-- Editing: the rich editor over the same pages. Lazy — Tiptap loads only when
         someone edits, never for reading. -->
    <LazyWidgetsDocsEditor
      v-if="editing && saveDocs"
      :widget-id="widgetId"
      :files="files"
      :path="activePath"
      :save="saveDocs"
      @done="onEditDone"
    />

    <!-- The builder is writing the docs — stay on this tab and show that, rather than
         dumping the user into Chat to watch a turn they started from here. -->
    <div
      v-else-if="busy && !docs.length"
      class="docs-generating flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-primary/25 bg-default/40 p-4 text-center"
      role="status"
      aria-live="polite"
    >
      <WidgetsDocsGeneratingArt />
      <div class="flex flex-col items-center gap-1">
        <p class="text-sm font-medium text-default">{{ t('widget.docs.creatingTitle') }}</p>
        <p class="max-w-72 text-xs leading-4 text-muted">{{ t('widget.docs.creatingBody') }}</p>
      </div>
      <Transition name="docs-quote" mode="out-in">
        <p v-if="quote" :key="quote" class="docs-quote max-w-72 text-[11px] leading-4 text-primary">
          {{ quote }}
        </p>
      </Transition>
      <UButton
        size="xs"
        color="neutral"
        variant="subtle"
        icon="i-lucide-square"
        :label="t('widget.stop')"
        @click="chat.stop()"
      />
    </div>

    <!-- Nothing written yet. Says what will fill it, and offers to start that build
         from here so the next README is one click away. -->
    <div
      v-else-if="!docs.length"
      class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-default bg-default/40 p-4 text-center"
    >
      <UIcon name="i-lucide-book-open" class="size-6 text-dimmed" />
      <p class="text-sm font-medium text-default">{{ t('widget.docs.emptyTitle') }}</p>
      <p class="max-w-72 text-xs leading-4 text-muted">{{ t('widget.docs.emptyBody') }}</p>
      <UButton
        class="mt-1"
        size="xs"
        color="primary"
        icon="i-lucide-sparkles"
        :label="t('widget.docs.create')"
        data-testid="create-docs"
        @click="createDocs"
      />
      <UButton
        v-if="canEdit"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-pencil"
        :label="t('widget.docs.writeYourself')"
        data-testid="write-docs"
        @click="startEditing"
      />
      <p v-if="failed" class="max-w-72 text-[11px] leading-snug text-error" role="status">
        {{ t('widget.docs.failed') }}
      </p>
    </div>

    <WidgetsDocsViewer v-else v-model:path="activePath" :files="files" fill>
      <template #actions>
        <UButton
          v-if="canEdit"
          size="3xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-pencil"
          :label="t('widget.docs.edit')"
          data-testid="edit-docs"
          @click="startEditing"
        />
      </template>
    </WidgetsDocsViewer>
  </div>
</template>

<style scoped>
.docs-quote-enter-active,
.docs-quote-leave-active {
  transition:
    opacity 0.28s ease,
    transform 0.28s ease,
    filter 0.28s ease;
}

.docs-quote-enter-from {
  opacity: 0;
  transform: translateY(6px);
  filter: blur(2px);
}

.docs-quote-leave-to {
  opacity: 0;
  transform: translateY(-6px);
  filter: blur(2px);
}

@media (prefers-reduced-motion: reduce) {
  .docs-quote-enter-active,
  .docs-quote-leave-active {
    transition: none;
  }

  .docs-quote-enter-from,
  .docs-quote-leave-to {
    transform: none;
    filter: none;
  }
}
</style>
