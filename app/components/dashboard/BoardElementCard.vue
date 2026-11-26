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
const title = computed(() => content.value.split('\n')[0]?.trim() || host.value)
const description = computed(() => content.value.split('\n').slice(1).join('\n').trim())
const items = computed(() => parseChecklist(content.value))
const mermaidSource = computed(() => `\`\`\`mermaid\n${content.value}\n\`\`\``)
</script>

<template>
  <div
    v-if="element.kind === 'link'"
    class="flex h-full w-full flex-col gap-1 overflow-hidden rounded-lg border border-default bg-elevated p-3 shadow-sm"
    :style="{ fontSize }"
  >
    <div class="flex min-w-0 items-center gap-2">
      <UIcon name="i-lucide-link" class="size-4 shrink-0 text-primary" />
      <span class="truncate font-medium text-highlighted">{{ title || t('widget.board.linkPlaceholder') }}</span>
    </div>
    <p v-if="description" class="line-clamp-3 whitespace-pre-wrap text-muted">{{ description }}</p>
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
          :class="[item.done ? 'border-primary bg-primary text-inverted' : 'border-default', interactive ? 'pointer-events-auto' : 'pointer-events-none']"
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
    class="board-card-scroll h-full w-full overflow-auto rounded-lg border border-default bg-elevated p-3 shadow-sm"
  >
    <p v-if="!content.trim()" class="text-sm text-muted">{{ t('widget.board.placeholder') }}</p>
    <MarkdownBody v-else :source="element.kind === 'doc' ? content : mermaidSource" :files="NO_FILES" />
  </div>
</template>
