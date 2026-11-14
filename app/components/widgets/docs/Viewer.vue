<script setup lang="ts">
// A widget's docs, read: README first, then `docs/**`, then any markdown filed somewhere else
// (badged, never hidden — dropping a page the author wrote because of its path would be
// worse). One component for every place docs are shown — the builder's Docs tab, the
// marketplace listing, a community post, the server-rendered listing page — so they cannot
// render the same docs differently.
//
// Takes the version's whole TREE, not just its markdown: the docs' pictures and videos are
// files of that tree (`assets/…`, ~/widgets/docsMedia), and they resolve against it.
import { docFiles, strayDocFiles, README_PATH, DOCS_DIR } from '~/widgets/docs'
import type { WidgetFile } from '~/widgets/files'

const props = withDefaults(defineProps<{
  files: readonly WidgetFile[]
  /** Fill the parent's height and scroll inside (the builder); otherwise flow with the page. */
  fill?: boolean
}>(), { fill: false })

/** The page being read — two-way, so the editor can open the same one. */
const activePath = defineModel<string>('path', { default: README_PATH })

const { t } = useI18n({ useScope: 'global' })

const docs = computed(() => [...docFiles([...props.files]), ...strayDocFiles([...props.files])])
const strayPaths = computed(() => new Set(strayDocFiles([...props.files]).map((f) => f.path)))

// A page can vanish under the selection (the rail moved to a version that predates it, or a
// build deleted it): fall back to the first one rather than rendering nothing.
watch(
  docs,
  (next) => {
    if (next.some((f) => f.path === activePath.value)) return
    activePath.value = next[0]?.path ?? README_PATH
  },
  { immediate: true }
)

const active = computed(() => docs.value.find((f) => f.path === activePath.value) ?? null)

/** README keeps its name; everything else drops the `docs/` prefix they all share. */
function docLabel(path: string): string {
  return path.startsWith(`${DOCS_DIR}/`) ? path.slice(DOCS_DIR.length + 1) : path
}

defineExpose({ docs })
</script>

<template>
  <div class="docs-viewer flex min-w-0 flex-col gap-2" :class="fill ? 'min-h-0 flex-1 overflow-hidden' : ''">
    <!-- One page: no switcher. A row holding a single chip teaches nothing. -->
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

    <div
      class="rounded-lg border border-default bg-default/40 p-3"
      :class="fill ? 'min-h-0 flex-1 overflow-y-auto' : ''"
    >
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
        <slot name="actions" :path="activePath" />
      </div>
      <!-- Markdown; MarkdownBody falls back to a code block only when the whole string
           looks like code, which a doc full of fenced examples never does. -->
      <CodeMarkdownBody v-if="active?.code.trim()" :source="active.code" :files="files" />
      <p v-else class="text-xs text-muted">{{ t('widget.docs.fileEmpty') }}</p>
    </div>
  </div>
</template>

<style scoped>
/* The switcher scrolls rather than wraps: six docs would otherwise take three rows of a
   panel the user dragged down to a few hundred pixels. */
.docs-switch {
  scrollbar-width: none;
}
.docs-switch::-webkit-scrollbar {
  display: none;
}
</style>
