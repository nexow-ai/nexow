<script setup lang="ts">
// Square-card widget picker for the Links tab — replaces the old <USelect> dropdown.
// Cards adapt EmptyHero.vue's library-gallery tile (thumbnail + bottom gradient
// title, aspect-square button) rather than AssetCard's heavier marketplace chrome,
// since none of that (price/author/stats) applies to picking a widget to link with.
//
// Sourced from useLinkableWidgets, which enumerates screen-first / workspace / other
// — reaching widgets beyond the current screen is the point of this redesign.
// Clicking a card creates the link immediately (bidirectional defaults off, same as
// the old dropdown's default) and hands off to the existing editor, where
// bidirectional is still one toggle away — no separate "confirm" step needed.
import { computed, onMounted, ref } from 'vue'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'
import { useLinkableWidgets, type LinkableScope } from '~/composables/links/useLinkableWidgets'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'

const props = defineProps<{ widgetId: string }>()
const emit = defineEmits<{ pick: [targetId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { entries } = useLinkableWidgets(() => props.widgetId)
const { thumbnailFor, loadThumbnails } = useWidgetThumbnails()
onMounted(loadThumbnails)

const query = ref('')
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return entries.value
  return entries.value.filter((e) => e.title.toLowerCase().includes(q))
})

const SCOPE_ORDER: LinkableScope[] = ['screen', 'workspace', 'other']
const SCOPE_LABEL_KEY: Record<LinkableScope, string> = {
  screen: 'links.scopeScreen',
  workspace: 'links.scopeWorkspace',
  other: 'links.scopeOther'
}

const groups = computed(() => {
  const buckets: Record<LinkableScope, typeof entries.value> = { screen: [], workspace: [], other: [] }
  for (const e of filtered.value) buckets[e.scope]!.push(e)
  return SCOPE_ORDER.map((scope) => ({ scope, items: buckets[scope]! })).filter((g) => g.items.length)
})

const gridEl = ref<HTMLElement | null>(null)
const { columns } = useGridColumns(gridEl, { minCardPx: 72, gapPx: 6 })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2">
    <UInput
      v-model="query"
      size="xs"
      icon="i-lucide-search"
      :placeholder="t('links.searchWidgets')"
    />

    <div v-if="!entries.length" class="px-1 py-4 text-center text-xs text-dimmed">
      {{ t('links.noWidgetsToLink') }}
    </div>

    <div v-else ref="gridEl" class="min-h-0 flex-1 overflow-y-auto pr-0.5">
      <p v-if="!groups.length" class="px-1 py-3 text-center text-[11px] text-dimmed">
        {{ t('widget.chat.connections.noMatches') }}
      </p>
      <div v-for="group in groups" :key="group.scope" class="mb-2 last:mb-0">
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
  </div>
</template>
