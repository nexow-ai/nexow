<script setup lang="ts">
// The PDF viewer's own controls under FileViewer's toolbar: pages, zoom and search when
// reading; the markup tools, undo and the Form panel while editing.
import { computed, ref, watch } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { PdfTool } from '~/files/pdfAnnotations'
import type { ZoomMode } from '~/files/pdfView'

const props = defineProps<{
  compact: boolean
  editing: boolean
  /** 1-based. */
  page: number
  pageCount: number
  zoom: number
  zoomMode: ZoomMode
  tool: PdfTool
  color: string
  palette: string[]
  canUndo: boolean
  canRedo: boolean
  hasForm: boolean
  formOpen: boolean
  thumbs: boolean
  searchOpen: boolean
  /** The file can't be edited here (encrypted): tools off. */
  locked: boolean
}>()

const emit = defineEmits<{
  page: [n: number]
  zoom: [mode: ZoomMode | 'in' | 'out']
  tool: [tool: PdfTool]
  color: [color: string]
  undo: []
  redo: []
  toggleThumbs: []
  toggleForm: []
  toggleSearch: []
}>()

const { t } = useI18n({ useScope: 'global' })

const pageInput = ref(String(props.page))
watch(() => props.page, (n) => (pageInput.value = String(n)))

function goPage() {
  const n = Math.round(Number(pageInput.value))
  if (Number.isFinite(n) && n >= 1 && n <= props.pageCount) emit('page', n)
  else pageInput.value = String(props.page)
}

const PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const zoomItems = computed<DropdownMenuItem[][]>(() => [
  (['auto', 'width', 'page'] as const).map((m) => ({
    label: t(`files.pdf.zoom.${m}`),
    type: 'checkbox' as const,
    checked: props.zoomMode === m,
    onSelect: () => emit('zoom', m)
  })),
  PRESETS.map((z) => ({
    label: `${Math.round(z * 100)}%`,
    type: 'checkbox' as const,
    checked: props.zoomMode === z,
    onSelect: () => emit('zoom', z)
  }))
])

const tools = computed(() => ([
  { id: 'none', icon: 'i-lucide-mouse-pointer-2' },
  { id: 'highlight', icon: 'i-lucide-highlighter' },
  { id: 'ink', icon: 'i-lucide-pen-line' },
  { id: 'text', icon: 'i-lucide-type' },
  { id: 'erase', icon: 'i-lucide-eraser' }
] as const).map((x) => ({ ...x, label: t(`files.pdf.tool.${x.id}`) })))

const showSwatches = computed(() => props.tool === 'highlight' || props.tool === 'ink' || props.tool === 'text')
</script>

<template>
  <!-- Reading in a widget box: a small floating pill, shown on hover. -->
  <div
    v-if="compact && !editing"
    class="absolute bottom-2 right-2 z-10 flex items-center gap-0.5 rounded-full border border-default bg-default/90 px-1 py-0.5 text-xs shadow-sm backdrop-blur transition-opacity opacity-0 group-hover/pdf:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100"
  >
    <span class="px-1.5 tabular-nums text-muted">{{ t('files.pdf.pageOf', { n: page, total: pageCount }) }}</span>
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-minus" :aria-label="t('files.pdf.zoom.out')" @click="emit('zoom', 'out')" />
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-plus" :aria-label="t('files.pdf.zoom.in')" @click="emit('zoom', 'in')" />
  </div>

  <template v-else>
    <!-- Navigation row (full screen). -->
    <div v-if="!compact" class="flex h-9 shrink-0 items-center gap-1 border-b border-default bg-default px-2">
      <UTooltip :text="thumbs ? t('files.pdf.thumbs.hide') : t('files.pdf.thumbs.show')">
        <UButton
          size="xs" color="neutral" :variant="thumbs ? 'soft' : 'ghost'" icon="i-lucide-panel-left"
          :aria-label="thumbs ? t('files.pdf.thumbs.hide') : t('files.pdf.thumbs.show')" :aria-pressed="thumbs"
          @click="emit('toggleThumbs')"
        />
      </UTooltip>
      <div class="flex items-center gap-1 text-xs text-muted">
        <UInput
          v-model="pageInput" size="xs" inputmode="numeric" class="w-12" :ui="{ base: 'text-center tabular-nums' }"
          :aria-label="t('files.pdf.pageInput')" @keydown.enter="goPage" @blur="goPage"
        />
        <span class="tabular-nums">/ {{ pageCount }}</span>
      </div>
      <div class="ms-auto flex items-center gap-0.5">
        <UTooltip :text="t('files.pdf.zoom.out')">
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-zoom-out" :aria-label="t('files.pdf.zoom.out')" @click="emit('zoom', 'out')" />
        </UTooltip>
        <UDropdownMenu :items="zoomItems" :content="{ align: 'center' }" :ui="{ content: 'min-w-36' }">
          <UButton size="xs" color="neutral" variant="ghost" trailing-icon="i-lucide-chevron-down" class="min-w-16 justify-center tabular-nums" :label="`${Math.round(zoom * 100)}%`" :aria-label="t('files.pdf.zoom.label')" />
        </UDropdownMenu>
        <UTooltip :text="t('files.pdf.zoom.in')">
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-zoom-in" :aria-label="t('files.pdf.zoom.in')" @click="emit('zoom', 'in')" />
        </UTooltip>
        <UTooltip :text="t('files.pdf.search.open')">
          <UButton
            size="xs" color="neutral" :variant="searchOpen ? 'soft' : 'ghost'" icon="i-lucide-search"
            :aria-label="t('files.pdf.search.open')" :aria-pressed="searchOpen" @click="emit('toggleSearch')"
          />
        </UTooltip>
      </div>
    </div>

    <!-- Tools row (editing). -->
    <div v-if="editing" class="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-default bg-default px-2">
      <UTooltip v-if="compact" :text="thumbs ? t('files.pdf.thumbs.hide') : t('files.pdf.thumbs.pages')">
        <UButton
          size="xs" color="neutral" :variant="thumbs ? 'soft' : 'ghost'" icon="i-lucide-panel-left"
          :aria-label="t('files.pdf.thumbs.pages')" :aria-pressed="thumbs" @click="emit('toggleThumbs')"
        />
      </UTooltip>
      <div class="flex shrink-0 items-center gap-0.5" role="toolbar" :aria-label="t('files.pdf.tool.label')">
        <UTooltip v-for="x in tools" :key="x.id" :text="x.label">
          <UButton
            size="xs" :color="tool === x.id ? 'primary' : 'neutral'" :variant="tool === x.id ? 'soft' : 'ghost'"
            :icon="x.icon" :aria-label="x.label" :aria-pressed="tool === x.id" :disabled="locked"
            @click="emit('tool', x.id)"
          />
        </UTooltip>
      </div>
      <div v-if="showSwatches && !locked" class="flex shrink-0 items-center gap-1 border-s border-default ps-2">
        <button
          v-for="c in palette" :key="c" type="button"
          class="size-5 rounded-full ring-offset-1 ring-offset-default transition-shadow"
          :class="c === color ? 'ring-2 ring-primary' : 'ring-1 ring-black/15 hover:ring-2 hover:ring-black/30'"
          :style="{ backgroundColor: c }"
          :aria-label="t('files.pdf.color', { color: c })" :aria-pressed="c === color"
          @click="emit('color', c)"
        />
      </div>
      <div class="flex shrink-0 items-center gap-0.5 border-s border-default ps-1">
        <UTooltip :text="t('files.pdf.undo')">
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" :aria-label="t('files.pdf.undo')" :disabled="!canUndo" @click="emit('undo')" />
        </UTooltip>
        <UTooltip :text="t('files.pdf.redo')">
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-redo-2" :aria-label="t('files.pdf.redo')" :disabled="!canRedo" @click="emit('redo')" />
        </UTooltip>
      </div>
      <UButton
        v-if="hasForm" class="ms-auto shrink-0" size="xs" color="neutral" :variant="formOpen ? 'soft' : 'ghost'"
        icon="i-lucide-clipboard-list" :label="compact ? undefined : t('files.pdf.form.title')" :aria-label="t('files.pdf.form.title')"
        :aria-pressed="formOpen" @click="emit('toggleForm')"
      />
    </div>
  </template>
</template>
