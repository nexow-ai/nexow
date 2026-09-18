<script setup lang="ts">
// The Docs tab — a widget's README and `docs/*.md`, rendered.
//
// It sits BEFORE Code in the strip on purpose: the README is what a widget says about
// itself, and it is the cheapest way to find out what a build actually does without
// reading the module. For a widget you installed, forked, or wrote three weeks ago it is
// the only such way.
//
// READ-ONLY, deliberately. Docs are written by the builder (the chat directive requires a
// README on every build) or dropped in through the Code tab's upload button; both paths
// commit a real version. An editor here would be a third way to write the same files with
// its own draft state and its own save semantics, for content nobody hand-edits often.
//
// The empty state's "Create docs" button is that first path without leaving this tab: it
// fires the SAME useWidgetChat().send() the Prompt tab uses, with a docs-only prompt, and
// stays here with a loader while the turn runs (including a detached background job).
//
// Like Code and Wires, it renders the version the RAIL is pointing at — the docs shown are
// the docs of the build being read, not of the build that happens to be running.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { CREATE_DOCS_PROMPT, docFiles, strayDocFiles, README_PATH, DOCS_DIR } from '~/widgets/docs'
import { useWidgetChat } from '~/composables/widgets/useWidgetChat'
import type { WidgetFile } from '~/widgets/files'

const QUOTE_MS = 3_200

const props = defineProps<{
  widgetId: string
  /** The selected version's whole tree. */
  files: WidgetFile[]
}>()

const { t, tm, rt } = useI18n({ useScope: 'global' })
const chat = useWidgetChat(() => props.widgetId)

/** README first, then `docs/**`. Markdown filed anywhere else is appended rather than
 *  hidden: the author can see it, and the badge says it is in the wrong place — dropping
 *  a file the user wrote because we disapprove of its path would be worse. */
const docs = computed(() => {
  const proper = docFiles(props.files)
  return [...proper, ...strayDocFiles(props.files)]
})

const strayPaths = computed(() => new Set(strayDocFiles(props.files).map((f) => f.path)))

const activePath = ref<string>(README_PATH)

// A doc can vanish under the selection — the rail moved to a version that predates it, or
// a build deleted it. Fall back to the first doc rather than rendering nothing while the
// list plainly shows entries.
watch(
  docs,
  (next) => {
    if (next.some((f) => f.path === activePath.value)) return
    activePath.value = next[0]?.path ?? README_PATH
  },
  { immediate: true }
)

const active = computed(() => docs.value.find((f) => f.path === activePath.value) ?? null)

/** The label a doc row shows: `README.md` keeps its name, everything else drops the
 *  `docs/` prefix that every one of them shares. */
function docLabel(path: string): string {
  return path.startsWith(`${DOCS_DIR}/`) ? path.slice(DOCS_DIR.length + 1) : path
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
    <!-- The builder is writing the docs — stay on this tab and show that, rather than
         dumping the user into Chat to watch a turn they started from here. -->
    <div
      v-if="busy && !docs.length"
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
      <p v-if="failed" class="max-w-72 text-[11px] leading-snug text-error" role="status">
        {{ t('widget.docs.failed') }}
      </p>
    </div>

    <template v-else>
      <!-- One doc: no switcher. A row of chips with a single chip in it is chrome that
           teaches nothing and costs a line of a panel that is often only a few tall. -->
      <div v-if="docs.length > 1" class="docs-switch flex shrink-0 items-center gap-1 overflow-x-auto">
        <UButton
          v-for="doc in docs"
          :key="doc.path"
          size="3xs"
          :color="doc.path === activePath ? 'primary' : 'neutral'"
          :variant="doc.path === activePath ? 'soft' : 'ghost'"
          class="shrink-0 font-mono"
          :icon="doc.path === README_PATH ? 'i-lucide-book-open' : 'i-lucide-file-text'"
          :label="docLabel(doc.path)"
          @click="activePath = doc.path"
        />
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto rounded-lg border border-default bg-default/40 p-3">
        <div class="mb-2 flex items-center gap-1.5 border-b border-default pb-1.5">
          <UIcon
            :name="activePath === README_PATH ? 'i-lucide-book-open' : 'i-lucide-file-text'"
            class="size-3 shrink-0 text-dimmed"
          />
          <span class="min-w-0 flex-1 truncate font-mono text-[10px] text-dimmed">{{ activePath }}</span>
          <UBadge
            v-if="strayPaths.has(activePath)"
            size="sm"
            color="warning"
            variant="subtle"
            :label="t('widget.docs.misplaced', { dir: DOCS_DIR })"
          />
        </div>
        <!-- `active` is markdown, and MarkdownBody falls back to a code block when a
             string looks like code — which a doc full of fenced examples never does. -->
        <CodeMarkdownBody v-if="active?.code.trim()" :source="active.code" />
        <p v-else class="text-xs text-muted">{{ t('widget.docs.fileEmpty') }}</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* The switcher scrolls rather than wraps: a widget with six docs would otherwise take
   three rows out of a panel the user dragged down to a few hundred pixels. */
.docs-switch {
  scrollbar-width: none;
}
.docs-switch::-webkit-scrollbar {
  display: none;
}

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
