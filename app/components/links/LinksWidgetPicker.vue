<script setup lang="ts">
// Phone-card widget picker for the Links tab — replaces the old <USelect> dropdown.
// Cards are the 9:16 phone card every widget gallery wears (main.css → "Phone
// cards"), in their lightest form — the capture fitted over a blur of itself, the
// name on a sliver of glass — rather than AssetCard's heavier marketplace chrome,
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
import { textTileBackground } from '~/utils/community/postVisual'

const props = defineProps<{
  entries: LinkableWidgetEntry[]
  /** Widgets this one is already linked to. A Link is upserted on the widget PAIR, so
   *  picking one of these reopens the existing link instead of adding a second — the
   *  badge is what makes that legible before the click rather than after it. */
  linkedIds?: string[]
}>()
const emit = defineEmits<{ pick: [targetId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { pictureFor, loadThumbnails } = useWidgetThumbnails()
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
const { columns } = useGridColumns(gridEl, { minCardPx: 88, gapPx: 6, max: 8 })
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
            class="picker-tile phone-card group relative aspect-[9/16] w-full min-w-0 overflow-hidden rounded-xl bg-elevated focus:outline-none"
            :class="{ 'picker-tile-linked': linked.has(entry.id) }"
            @click="emit('pick', entry.id)"
          >
            <template v-if="pictureFor(entry.id)">
              <img
                :src="pictureFor(entry.id)"
                alt=""
                aria-hidden="true"
                class="phone-backdrop absolute inset-0 h-full w-full object-cover"
                loading="lazy"
              >
              <img
                :src="pictureFor(entry.id)"
                :alt="entry.title"
                class="absolute inset-0 h-full w-full object-contain"
                loading="lazy"
              >
            </template>
            <span
              v-else
              class="absolute inset-0 flex items-center justify-center pb-5"
              :style="{ background: textTileBackground(entry.id) }"
            >
              <span class="flex size-8 items-center justify-center rounded-full bg-white/18 ring-1 ring-white/35">
                <UIcon name="i-lucide-layout-dashboard" class="size-4 text-white" />
              </span>
            </span>
            <span
              v-if="linked.has(entry.id)"
              class="phone-badge absolute left-1 top-1 z-10"
              :aria-label="t('links.alreadyLinked')"
            >
              <UIcon name="i-lucide-link" class="size-2.5" />
            </span>
            <span
              class="phone-glass pointer-events-none absolute inset-x-1 bottom-1 truncate rounded-lg px-1.5 py-1 text-left text-[9.5px] font-semibold leading-tight text-white"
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
/* The rim is a box-shadow on the shared phone card, so ring utilities can't draw it. */
.picker-tile {
  box-shadow: 0 0 0 1px var(--ui-border);
}

.picker-tile:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 8px 18px -10px rgb(0 0 0 / 0.45);
}

.picker-tile-linked,
.picker-tile-linked:hover {
  box-shadow: 0 0 0 1.5px color-mix(in oklch, var(--ui-primary) 65%, transparent);
}

.picker-tile:focus-visible {
  box-shadow: 0 0 0 2px var(--ui-primary);
}
</style>
