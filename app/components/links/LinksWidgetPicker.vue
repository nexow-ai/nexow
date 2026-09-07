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

const props = defineProps<{
  entries: LinkableWidgetEntry[]
  /** Widgets this one is already linked to. A Link is upserted on the widget PAIR, so
   *  picking one of these reopens the existing link instead of adding a second — the
   *  badge is what makes that legible before the click rather than after it. */
  linkedIds?: string[]
}>()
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

const linked = computed(() => new Set(props.linkedIds ?? []))

const gridEl = ref<HTMLElement | null>(null)
// These tiles never span, so they don't inherit the span grid's 3-column cap: at 72px
// a narrow inspector still fits four or five per row, and the whole point of the
// unified list is that widgets and sources are scannable together without a long scroll.
const { columns } = useGridColumns(gridEl, { minCardPx: 72, gapPx: 6, max: 8 })
</script>

<template>
  <div ref="gridEl" class="flex flex-col gap-2">
    <div v-for="group in groups" :key="group.scope">
      <p class="mb-1.5 flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
        {{ t(SCOPE_LABEL_KEY[group.scope]) }}
        <span class="rounded-full bg-elevated px-1.5 py-px text-[9.5px] font-medium normal-case tracking-normal text-muted">
          {{ group.items.length }}
        </span>
        <!-- A wire can reach any widget in the account, but only the VISIBLE workspace
             keeps its widgets running (useWidgetsActive's mount gate), so a wire to
             another one delivers nothing until you switch to it. Wiring across is still
             worth offering — say what it costs instead of hiding it. -->
        <span v-if="group.scope === 'other'" class="min-w-0 truncate text-[9.5px] font-normal normal-case tracking-normal text-dimmed">
          · {{ t('links.scopeOtherNote') }}
        </span>
      </p>
      <div class="grid gap-1.5" :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }">
        <UTooltip
          v-for="entry in group.items"
          :key="entry.id"
          :text="linked.has(entry.id) ? `${entry.title} · ${t('links.alreadyLinked')}` : entry.title"
        >
          <button
            type="button"
            class="picker-tile group relative aspect-square w-full min-w-0 overflow-hidden rounded-lg border bg-elevated/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :class="linked.has(entry.id) ? 'picker-tile-linked' : 'border-default'"
            @click="emit('pick', entry.id)"
          >
            <span
              v-if="linked.has(entry.id)"
              class="absolute left-1 top-1 z-10 flex size-4 items-center justify-center rounded-full bg-default/85 text-primary"
              :aria-label="t('links.alreadyLinked')"
            >
              <UIcon name="i-lucide-link" class="size-2.5" />
            </span>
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

<style scoped>
.picker-tile-linked {
  border-color: color-mix(in oklch, var(--ui-primary) 50%, var(--ui-border));
}
</style>
