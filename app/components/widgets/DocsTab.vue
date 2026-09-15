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
// Like Code and Wires, it renders the version the RAIL is pointing at — the docs shown are
// the docs of the build being read, not of the build that happens to be running.
import { computed, ref, watch } from 'vue'
import { docFiles, strayDocFiles, README_PATH, DOCS_DIR } from '~/widgets/docs'
import type { WidgetFile } from '~/widgets/files'

const props = defineProps<{
  /** The selected version's whole tree. */
  files: WidgetFile[]
}>()

const { t } = useI18n({ useScope: 'global' })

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
</script>

<template>
  <div class="docs-tab flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
    <!-- Nothing written yet. Says what will fill it rather than just "empty": a widget
         gets its README from its next build, so this is a state that resolves itself. -->
    <div
      v-if="!docs.length"
      class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-default bg-default/40 p-4 text-center"
    >
      <UIcon name="i-lucide-book-open" class="size-6 text-dimmed" />
      <p class="text-sm font-medium text-default">{{ t('widget.docs.emptyTitle') }}</p>
      <p class="max-w-72 text-xs leading-4 text-muted">{{ t('widget.docs.emptyBody') }}</p>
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
</style>
