<script setup lang="ts">
// What a marketplace shelf shows when it has nothing on it.
//
// There are two very different reasons a shelf is blank, and one line of grey text
// used to serve both:
//
//   FILTERED  — the shelf has things, this VIEW doesn't. The fix is to loosen a
//               filter, so the filters themselves are on screen, each liftable on
//               its own, next to a clear-everything button.
//   EMPTY     — nobody has published one of these yet. The fix is to publish, so
//               the button goes to where THIS kind is published from (the library
//               tab for widgets/screens/workspaces, the Bots/Agents/Themes panel
//               for the rest) — and, when the catalogue has probed the other
//               shelves, chips point at the ones that do have something.
//
// Both states get the animated art (MarketplaceEmptyArt), which is the part that
// makes a young marketplace feel alive rather than broken.
import { ASSET_ICONS, type AssetKind } from '~/marketplace/assetTypes'

/** The six shelves plus the seller's two ledgers — see MarketplaceEmptyArt. */
type ShelfKind = AssetKind | 'listings' | 'purchases'

const props = withDefaults(
  defineProps<{
    kind: ShelfKind
    /** Filters are narrowing the shelf: the shelf isn't empty, this view is. */
    filtered?: boolean
    /** The filters currently on, so each can be lifted without clearing the rest. */
    chips?: { id: string; label: string; icon: string }[]
    /** Shelves that DO have something — under the same filters, when there are any.
     *  `capped` means the count hit the probe's ceiling ("9+"). */
    suggestions?: { kind: AssetKind; count: number; capped?: boolean }[]
  }>(),
  { filtered: false, chips: () => [], suggestions: () => [] }
)

const emit = defineEmits<{
  /** Drop every filter at once. */
  clear: []
  /** Drop one filter (the chip's id). */
  lift: [id: string]
  /** Show another shelf. */
  pick: [kind: AssetKind]
}>()

const { t } = useI18n({ useScope: 'global' })
const { openLibraryTab } = useWidgetLibrary()
const { botsOpen } = useBotsPanel()
const { agentsOpen } = useAgentsPanel()
const { themesOpen } = useThemesPanel()

const title = computed(() =>
  props.filtered ? t('marketplace.empty.filteredTitle') : t(`marketplace.empty.${props.kind}.title`)
)
const body = computed(() =>
  props.filtered ? t('marketplace.empty.filteredBody') : t(`marketplace.empty.${props.kind}.body`)
)
const cta = computed(() => t(`marketplace.empty.${props.kind}.cta`))

/** Purchases is the one shelf you don't fill by publishing — you fill it by buying. */
const ctaIcon = computed(() => (props.kind === 'purchases' ? 'i-lucide-store' : 'i-lucide-upload'))

/**
 * Where this kind is published FROM. A marketplace shelf can't publish anything
 * itself — the thing being shared lives in the library, the fleet, the agent panel
 * or the theme list — so the button's whole job is to open the right one.
 */
function onCta() {
  switch (props.kind) {
    case 'screen':
      openLibraryTab('screens')
      break
    case 'workspace':
      openLibraryTab('workspaces')
      break
    case 'bot':
      botsOpen.value = true
      break
    case 'agent':
      agentsOpen.value = true
      break
    case 'theme':
      themesOpen.value = true
      break
    case 'purchases':
      emit('pick', 'widget')
      break
    default:
      // Widgets and the seller's empty ledger both start in the saved-widgets tab.
      openLibraryTab('library')
  }
}

function kindLabel(kind: AssetKind): string {
  return t(`marketplace.kinds.${kind}`)
}

/** Suggestions mean two different things either side of the filter line: with
 *  filters on they are where the SEARCH still matches, with none they are simply
 *  the shelves that aren't bare. */
const elsewhereLabel = computed(() =>
  props.filtered ? t('marketplace.empty.elsewhereMatches') : t('marketplace.empty.elsewhere')
)
</script>

<template>
  <div class="shelf flex flex-col items-center gap-3 px-5 py-6 text-center">
    <MarketplaceEmptyArt :kind="props.kind" :label="t('marketplace.empty.replay')" />

    <div class="flex flex-col items-center gap-1">
      <h3 class="text-sm font-semibold tracking-tight text-highlighted">{{ title }}</h3>
      <p class="max-w-[20rem] text-[11px] leading-4 text-muted">{{ body }}</p>
    </div>

    <!-- Filtered: the filters, each one liftable, and the way out of all of them. -->
    <template v-if="props.filtered">
      <div v-if="props.chips.length" class="flex flex-wrap items-center justify-center gap-1.5">
        <button
          v-for="chip in props.chips"
          :key="chip.id"
          type="button"
          class="group/chip inline-flex h-7 max-w-[12rem] items-center gap-1 rounded-full bg-elevated px-2.5 text-[11px] font-medium text-muted ring-1 ring-inset ring-default transition-colors hover:bg-elevated/70 hover:text-highlighted"
          :aria-label="t('marketplace.empty.lift', { name: chip.label })"
          @click="emit('lift', chip.id)"
        >
          <UIcon :name="chip.icon" class="size-3 shrink-0" />
          <span class="truncate">{{ chip.label }}</span>
          <UIcon
            name="i-lucide-x"
            class="size-3 shrink-0 text-dimmed transition-colors group-hover/chip:text-highlighted"
          />
        </button>
      </div>
      <UButton
        :label="t('marketplace.empty.clear')"
        icon="i-lucide-filter-x"
        color="primary"
        variant="soft"
        size="xs"
        @click="emit('clear')"
      />
    </template>

    <!-- Nothing published yet: the way to be the first. -->
    <UButton v-else :label="cta" :icon="ctaIcon" color="primary" variant="soft" size="xs" @click="onCta" />

    <!-- Where to go instead — the shelves that aren't bare, or, when a search is
         running, the ones it still matches on. -->
    <div v-if="props.suggestions.length" class="flex flex-col items-center gap-1.5 pt-1">
      <p class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ elsewhereLabel }}</p>
      <div class="flex flex-wrap items-center justify-center gap-1.5">
        <button
          v-for="suggestion in props.suggestions"
          :key="suggestion.kind"
          type="button"
          class="inline-flex h-7 items-center gap-1 rounded-full bg-elevated/50 px-2.5 text-[11px] font-medium text-muted ring-1 ring-inset ring-default transition-colors hover:bg-elevated hover:text-highlighted"
          @click="emit('pick', suggestion.kind)"
        >
          <UIcon :name="ASSET_ICONS[suggestion.kind]" class="size-3 shrink-0" />
          {{ kindLabel(suggestion.kind) }}
          <span class="tabular-nums text-dimmed">{{ suggestion.count }}{{ suggestion.capped ? '+' : '' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The shelf assembles rather than appearing: art, then copy, then the way out.
   Keyed on kind at the call site, so switching shelves replays it. */
.shelf > * {
  animation: shelf-rise 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.shelf > *:nth-child(2) {
  animation-delay: 0.06s;
}

.shelf > *:nth-child(3) {
  animation-delay: 0.12s;
}

.shelf > *:nth-child(4) {
  animation-delay: 0.18s;
}

@keyframes shelf-rise {
  from {
    opacity: 0;
    transform: translateY(7px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .shelf > * {
    animation: none;
  }
}
</style>
