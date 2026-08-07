<script setup lang="ts">
// Square-card widget picker for the Links tab — replaces the old <USelect> dropdown.
// Cards adapt EmptyHero.vue's library-gallery tile (thumbnail + bottom gradient
// title, aspect-square button) rather than AssetCard's heavier marketplace chrome,
// since none of that (price/author/stats) applies to picking a widget to link with.
//
// Entries arrive already filtered and in screen-first / workspace / other order
// (useLinkInventory → useLinkableWidgets); reaching widgets beyond the current screen
// is the point of this picker, and the scope headings are what make that legible.
// Clicking a card creates the link immediately (bidirectional defaults off, same as
// the old dropdown's default) and hands off to the existing editor, where
// bidirectional is still one toggle away — no separate "confirm" step needed.
//
// Search and kind filtering live in the parent: widgets, connections, bots and agents
// are browsed together in one list now, so one query has to filter all four at once.
import { computed, onMounted, ref } from 'vue'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'
import type { LinkableScope, LinkableWidgetEntry } from '~/composables/links/useLinkableWidgets'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'

const props = defineProps<{ entries: LinkableWidgetEntry[] }>()
const emit = defineEmits<{ pick: [targetId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { thumbnailFor, loadThumbnails } = useWidgetThumbnails()
onMounted(loadThumbnails)

const SCOPE_ORDER: LinkableScope[] = ['screen', 'workspace', 'other']
const SCOPE_LABEL_KEY: Record<LinkableScope, string> = {
  screen: 'links.scopeScreen',
  workspace: 'links.scopeWorkspace',
  other: 'links.scopeOther'
}

const groups = computed(() => {
  const buckets: Record<LinkableScope, LinkableWidgetEntry[]> = { screen: [], workspace: [], other: [] }
  for (const e of props.entries) buckets[e.scope]!.push(e)
  return SCOPE_ORDER.map((scope) => ({ scope, items: buckets[scope]! })).filter((g) => g.items.length)
})

const gridEl = ref<HTMLElement | null>(null)
// These tiles never span, so they don't inherit the span grid's 3-column cap: at 72px
// a narrow inspector still fits four or five per row, and the whole point of the
// unified list is that widgets and sources are scannable together without a long scroll.
const { columns } = useGridColumns(gridEl, { minCardPx: 72, gapPx: 6, max: 8 })
</script>

<template>
  <div ref="gridEl" class="flex flex-col gap-2">
    <div v-for="group in groups" :key="group.scope">
      <p class="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
        {{ t(SCOPE_LABEL_KEY[group.scope]) }}
        <span class="ml-1 font-medium opacity-70">{{ group.items.length }}</span>
      </p>
      <div class="grid gap-1.5" :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }">
        <UTooltip
          v-for="entry in group.items"
          :key="entry.id"
          :text="entry.title"
        >
          <button
            type="button"
            class="picker-tile group relative aspect-square w-full min-w-0 overflow-hidden rounded-lg border border-default bg-elevated/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="emit('pick', entry.id)"
          >
            <img
              v-if="thumbnailFor(entry.id)"
              :src="thumbnailFor(entry.id)"
              :alt="entry.title"
              class="absolute inset-0 h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
              loading="lazy"
            >
            <div v-else class="flex h-full w-full items-center justify-center">
              <UIcon name="i-lucide-layout-dashboard" class="size-4 text-dimmed" />
            </div>
            <span
              class="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1 pb-0.5 pt-3 text-left text-[9px] font-medium leading-tight text-white"
            >
              {{ entry.title }}
            </span>
          </button>
        </UTooltip>
      </div>
    </div>
  </div>
</template>
