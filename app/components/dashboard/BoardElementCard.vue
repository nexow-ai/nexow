<script setup lang="ts">
// The body of a content card on the board — a link, a markdown doc, a checklist, a
// mermaid diagram or chart — as it reads when nobody is editing it. Shared by the live
// canvas and the read-only shared screen; editing (the raw text) is the live box's job.
// Markdown goes through MarkdownBody, which sanitizes it and draws ```mermaid blocks.
import { parseChecklist, safeLinkHref, type BoardElement } from '~/utils/dashboard/boardElement'

const props = defineProps<{ element: BoardElement; interactive?: boolean }>()
const emit = defineEmits<{ toggle: [index: number] }>()

const { t } = useI18n({ useScope: 'global' })
// A files list (even empty) is what turns on MarkdownBody's mermaid drawing.
const NO_FILES: never[] = []

const fontSize = computed(() => `${props.element.fontSize ?? 14}px`)
const content = computed(() => props.element.content ?? '')
const href = computed(() => safeLinkHref(props.element.src))
const host = computed(() => {
  if (!href.value) return ''
  try { return new URL(href.value).hostname.replace(/^www\./, '') } catch { return '' }
})
// What the page says about itself (title, description, picture, favicon), through the
// app's session-cached, auth- and SSRF-gated unfurl. Signed out or blocked = nothing,
// and the card reads from its own text alone. Its own text always wins.
const { snapshotFor, resolveSite } = useSitePreview()
const snap = computed(() => (props.element.kind === 'link' && href.value ? snapshotFor(href.value) ?? null : null))
watch(href, (url) => { if (url && props.element.kind === 'link') void resolveSite(url) }, { immediate: true })
const title = computed(() => content.value.split('\n')[0]?.trim() || snap.value?.title || host.value)
const description = computed(() => content.value.split('\n').slice(1).join('\n').trim() || (content.value.trim() ? '' : snap.value?.description ?? ''))
const picture = computed(() => safeLinkHref(snap.value?.thumbnailUrl))
const icon = computed(() => safeLinkHref(snap.value?.iconUrl))
const items = computed(() => parseChecklist(content.value))
const mermaidSource = computed(() => `\`\`\`mermaid\n${content.value}\n\`\`\``)
</script>

<template>
  <div
    v-if="element.kind === 'link'"
    class="flex h-full w-full flex-col gap-1 overflow-hidden rounded-lg border border-default bg-elevated p-3 shadow-sm"
    :style="{ fontSize }"
  >
    <img v-if="picture" :src="picture" alt="" draggable="false" loading="lazy" referrerpolicy="no-referrer" class="pointer-events-none min-h-0 w-full flex-1 rounded object-cover">
    <div class="flex min-w-0 shrink-0 items-center gap-2">
      <img v-if="icon" :src="icon" alt="" draggable="false" referrerpolicy="no-referrer" class="pointer-events-none size-4 shrink-0 rounded-sm">
      <UIcon v-else name="i-lucide-link" class="size-4 shrink-0 text-primary" />
      <span class="truncate font-medium text-highlighted">{{ title || t('widget.board.linkPlaceholder') }}</span>
    </div>
    <p v-if="description" class="shrink-0 whitespace-pre-wrap text-muted" :class="picture ? 'line-clamp-2' : 'line-clamp-3'">{{ description }}</p>
    <a
      v-if="href"
      :href="href"
      target="_blank"
      rel="noopener noreferrer nofollow"
      data-board-tool
      class="pointer-events-auto mt-auto truncate text-xs text-primary underline underline-offset-2"
      @pointerdown.stop
      @click.stop
    >{{ host }}</a>
  </div>

  <div
    v-else-if="element.kind === 'checklist'"
    class="h-full w-full overflow-auto rounded-lg border border-default bg-elevated p-3 shadow-sm"
    :style="{ fontSize }"
  >
    <p v-if="!items.length" class="text-muted">{{ t('widget.board.placeholder') }}</p>
    <ul class="space-y-1.5">
      <li v-for="(item, i) in items" :key="i" class="flex items-start gap-2">
        <button
          type="button"
          :data-board-tool="interactive ? '' : undefined"
          class="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border"
          :class="[item.done ? 'border-primary bg-primary text-inverted' : 'border-[color:var(--ui-text-dimmed)]', interactive ? 'pointer-events-auto' : 'pointer-events-none']"
          :aria-pressed="item.done"
          :aria-label="item.text"
          @pointerdown.stop
          @click.stop="emit('toggle', i)"
        >
          <UIcon v-if="item.done" name="i-lucide-check" class="size-3" />
        </button>
        <span class="break-words" :class="item.done ? 'text-muted line-through' : 'text-default'">{{ item.text }}</span>
      </li>
    </ul>
  </div>

  <div
    v-else-if="element.kind === 'doc' || element.kind === 'mermaid'"
    class="board-card-scroll h-full w-full rounded-lg border border-default bg-elevated p-3 shadow-sm"
    :class="element.kind === 'mermaid' ? 'board-card-fit overflow-hidden' : 'overflow-auto'"
  >
    <p v-if="!content.trim()" class="text-sm text-muted">{{ t('widget.board.placeholder') }}</p>
    <CodeMarkdownBody v-else :source="element.kind === 'doc' ? content : mermaidSource" :files="NO_FILES" />
  </div>
</template>

<style scoped>
/* A diagram card shows the whole diagram, scaled to the card (its svg keeps its
   aspect ratio through the viewBox); a doc scrolls instead. */
.board-card-fit :deep(.md-body),
.board-card-fit :deep(.md-body > div),
.board-card-fit :deep(.md-mermaid) {
  height: 100%;
  margin: 0;
}
.board-card-fit :deep(.md-mermaid svg) {
  width: 100%;
  height: 100%;
  max-width: 100%;
}
</style>
