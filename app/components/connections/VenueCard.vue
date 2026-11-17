<script setup lang="ts">
import { computed } from 'vue'
import {
  ASSET_CLASS_BY_ID,
  ASSET_CLASS_ICONS,
  CAPABILITY_BADGES,
  CAPABILITY_ICONS,
  CATALOG_FACET_COLORS,
  INSTRUMENT_TYPE_BY_ID,
  INSTRUMENT_TYPE_ICONS,
  VENUE_TYPE_ICONS,
  venueTypeLabelKey,
  type CatalogFacetGroup,
  type CatalogVenue
} from '~/connections/connectionCatalog'
import { PROVIDERS } from '~/connections'

const props = withDefaults(defineProps<{
  venue: CatalogVenue
  connectionCount: number
  /** Same definition as useConnections().isVenueConnected (stored account OR keyless). */
  connected: boolean
  /** `row` = list strip; `tile` = card cell for multi-column grids. */
  layout?: 'row' | 'tile'
}>(), { layout: 'row' })
defineEmits<{ select: [] }>()

const { t } = useI18n({ useScope: 'global' })

/** Keyless/public data — provider serves data without a saved API key. */
const isPublic = computed(() => {
  const provider = PROVIDERS[props.venue.id]
  return !!provider && !provider.requiresKey
})
/** Real saved connection(s) with credentials stored. */
const hasAccount = computed(() => props.connectionCount > 0)

const tooltipUi = {
  content:
    'flex items-center gap-1.5 bg-default text-highlighted shadow-sm rounded-sm ring ring-default h-auto min-h-6 px-2.5 py-1 text-xs select-none'
}

interface TraitItem {
  key: string
  icon: string
  label: string
  facet: CatalogFacetGroup
}

/** Flat trait row: venue type → asset classes → instrument types → capabilities. */
const traitIcons = computed(() => {
  const items: TraitItem[] = []

  const vt = props.venue.venue_type
  if (VENUE_TYPE_ICONS[vt]) {
    items.push({
      key: `vt-${vt}`,
      icon: VENUE_TYPE_ICONS[vt],
      label: t(venueTypeLabelKey(vt)),
      facet: 'venue_type'
    })
  }

  for (const cap of props.venue.capabilities) {
    items.push({
      key: `cap-${cap}`,
      icon: CAPABILITY_ICONS[cap],
      label: t(CAPABILITY_BADGES[cap].labelKey),
      facet: 'capability'
    })
  }

  for (const ac of props.venue.asset_classes) {
    const icon = ASSET_CLASS_ICONS[ac]
    if (!icon) continue
    items.push({
      key: `ac-${ac}`,
      icon,
      label: ASSET_CLASS_BY_ID[ac]?.name ?? ac.replace('_', ' '),
      facet: 'asset_class'
    })
  }

  for (const it of props.venue.instrument_types) {
    const icon = INSTRUMENT_TYPE_ICONS[it]
    if (!icon) continue
    items.push({
      key: `it-${it}`,
      icon,
      label: INSTRUMENT_TYPE_BY_ID[it]?.label ?? it.replace('_', ' '),
      facet: 'instrument_type'
    })
  }

  return items
})
</script>

<template>
  <button
    type="button"
    class="venue-card w-full rounded-lg border p-2 text-left transition"
    :class="[
      layout === 'tile'
        ? 'flex h-full flex-col items-stretch gap-2 p-2.5'
        : 'flex items-center gap-2.5',
      venue.available ? '' : 'opacity-70',
      connected ? 'venue-card--connected' : ''
    ]"
    @click="$emit('select')"
  >
    <div
      class="flex shrink-0 items-center"
      :class="layout === 'tile' ? 'justify-between gap-2' : undefined"
    >
      <div
        class="flex shrink-0 items-center justify-center overflow-hidden rounded-md"
        :class="[
          layout === 'tile' ? 'size-11' : 'size-9',
          venue.logoUrl
            ? venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
            : 'bg-elevated'
        ]"
      >
        <img
          v-if="venue.logoUrl"
          :src="venue.logoUrl"
          :alt="venue.name"
          class="size-full object-center"
          :class="venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-1'"
        />
        <span v-else class="text-sm font-semibold text-muted">{{ venue.name.charAt(0) }}</span>
      </div>
      <UIcon
        v-if="layout === 'tile'"
        name="i-lucide-chevron-right"
        class="size-4 shrink-0 text-dimmed"
      />
    </div>

    <div class="min-w-0" :class="layout === 'tile' ? 'flex flex-1 flex-col gap-1.5' : 'flex-1'">
      <div class="flex min-w-0 flex-wrap items-center gap-1">
        <span
          class="font-medium text-highlighted"
          :class="layout === 'tile' ? 'line-clamp-2 text-[13px] leading-snug' : 'truncate text-sm'"
        >{{ venue.name }}</span>
        <span
          v-if="venue.fast"
          class="mb-0.5 inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/15 px-1 py-px text-[8px] font-semibold uppercase tracking-wide text-primary"
        ><UIcon name="i-lucide-zap" class="size-2" />{{ $t('connections.catalog.fast') }}</span>
        <span
          v-if="venue.beta"
          class="mb-0.5 shrink-0 rounded bg-warning/15 px-1 py-px text-[8px] font-semibold uppercase tracking-wide text-warning"
        >{{ $t('connections.catalog.beta') }}</span>
        <span
          v-else-if="!venue.available"
          class="mb-0.5 shrink-0 rounded bg-elevated px-1 py-px text-[8px] font-semibold uppercase tracking-wide text-dimmed"
        >{{ $t('connections.catalog.comingSoon') }}</span>
        <UTooltip
          v-if="isPublic"
          :content="{ side: 'top' }"
          :ui="tooltipUi"
          class="mb-0.5 inline-flex shrink-0"
        >
          <span
            class="inline-flex size-4 shrink-0 items-center justify-center rounded bg-success/15 text-success"
            :aria-label="$t('connections.catalog.publicData')"
          >
            <UIcon name="i-lucide-globe" class="size-2.5" />
          </span>
          <template #content>
            <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
              <UIcon name="i-lucide-globe" class="size-3.5 shrink-0" />
              <span>{{ $t('connections.catalog.publicData') }}</span>
            </span>
          </template>
        </UTooltip>
        <UTooltip
          v-if="hasAccount"
          :content="{ side: 'top' }"
          :ui="tooltipUi"
          class="mb-0.5 inline-flex shrink-0"
        >
          <span
            class="inline-flex size-4 shrink-0 items-center justify-center rounded bg-primary/15 text-primary"
            :aria-label="$t('connections.catalog.connectedAccount')"
          >
            <UIcon name="i-lucide-plug" class="size-2.5" />
          </span>
          <template #content>
            <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
              <UIcon name="i-lucide-plug" class="size-3.5 shrink-0" />
              <span>{{ $t('connections.catalog.accounts', { count: connectionCount }, connectionCount) }}</span>
            </span>
          </template>
        </UTooltip>
      </div>
      <div
        class="flex flex-wrap items-center gap-1"
        :class="layout === 'tile' ? 'mt-auto' : 'mt-0.5'"
      >
        <UTooltip
          v-for="trait in traitIcons"
          :key="trait.key"
          :content="{ side: 'top' }"
          :ui="tooltipUi"
        >
          <span
            class="inline-flex size-5 shrink-0 items-center justify-center rounded"
            :class="CATALOG_FACET_COLORS[trait.facet].icon"
          >
            <UIcon :name="trait.icon" class="size-3" />
          </span>
          <template #content>
            <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
              <UIcon :name="trait.icon" class="size-3.5 shrink-0" />
              <span>{{ trait.label }}</span>
            </span>
          </template>
        </UTooltip>
      </div>
    </div>

    <UIcon
      v-if="layout === 'row'"
      name="i-lucide-chevron-right"
      class="size-4 shrink-0 text-dimmed"
    />
  </button>
</template>

<style scoped>
.venue-card {
  border-color: var(--ui-border);
}

.venue-card:not(.venue-card--connected):hover {
  border-color: color-mix(in oklch, var(--ui-primary) 50%, transparent);
  background-color: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 50%, transparent);
}

/*
 * Connected venues wear a light that circles the card's border.
 *
 * It used to animate a registered custom property (`@property --…-angle`, 0→360deg) that a
 * conic-gradient read. That is a STYLE animation: the compositor cannot run it, so every
 * frame re-resolved the gradient and repainted the card on the main thread — 17 connected
 * cards were 54% of a pegged core with the Connections panel merely open and idle (measured
 * with test/perf: 105% main-thread busy, 30fps, 2s of style recalc per 3s).
 *
 * Now the gradient is static and a pseudo-element ROTATES under a card-coloured plate:
 * `rotate` is compositor-only, so the spin costs no main-thread time at all. The ring is the
 * 1px of the card's own border showing the rotating layer through (`overflow: clip` with a
 * border-box clip margin lets the pseudo paint into the border area, rounded by the card).
 */
.venue-card--connected {
  --venue-connected-card-bg: color-mix(in oklch, var(--ui-bg) 96%, var(--ui-primary));
  --venue-connected-card-bg-hover: color-mix(
    in oklch,
    var(--ui-bg-elevated, var(--ui-bg)) 94%,
    var(--ui-primary)
  );

  position: relative;
  isolation: isolate;
  overflow: clip;
  overflow-clip-margin: border-box;
  border-color: transparent;
}

.venue-card--connected::before,
.venue-card--connected::after {
  content: '';
  position: absolute;
  pointer-events: none;
}

/* The light: a square wider than the card's diagonal, centred, spinning on the compositor. */
.venue-card--connected::before {
  z-index: -2;
  left: 50%;
  top: 50%;
  width: max(220%, 260px);
  aspect-ratio: 1;
  translate: -50% -50%;
  background: conic-gradient(
    from 0deg,
    transparent 0deg,
    transparent 215deg,
    color-mix(in oklch, var(--ui-primary) 12%, transparent) 250deg,
    color-mix(in oklch, var(--ui-primary) 90%, white) 300deg,
    color-mix(in oklch, var(--ui-primary) 12%, transparent) 335deg,
    transparent 360deg
  );
  animation: venue-connected-border-spin 2.8s linear infinite;
}

/* The plate: the card's own fill over the padding box, so only the 1px border ring lets the light through. */
.venue-card--connected::after {
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: var(--venue-connected-card-bg);
}

.venue-card--connected:hover::after {
  background: var(--venue-connected-card-bg-hover);
}

@keyframes venue-connected-border-spin {
  to {
    rotate: 360deg;
  }
}

@media (prefers-reduced-motion: reduce) {
  .venue-card--connected::before {
    animation: none;
  }
}
</style>
