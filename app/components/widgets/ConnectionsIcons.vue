<script setup lang="ts">
// Leading cluster of connection logos, shown BEFORE a widget/group title in the
// header. Each logo is a venue the widget's runtime resolved to, or that its code
// statically names; hovering a logo reveals that venue's connection detail (the
// account it reads from / sends to, plus env + status). A trailing globe covers
// any custom, non-bridge fetch, and a globe for the public APIs it reads through the
// keyless ctx.data.http() proxy. Replaces the old right-side "connections" popover
// button — connections now read inline with the title.
//
// Same data model as the old button: buildRows merges runtime usage
// (useWidgetConnections, accurate) with a static scan of the active code
// (scanWidgetCode, covers venues named before a request runs + custom fetches),
// and WidgetConnectionsList renders the hover detail.
import { computed, ref, watch } from 'vue'
import { getActiveVersion } from '~/widgets/db'
import { scannableCode } from '~/widgets/files'
import { useWidgetConnectionRows, type VenueRow, type WidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'
import type { ScannedOpenApi } from '~/connections/scanWidgetCode'

const props = withDefaults(defineProps<{
  widgets: { id: string; title: string }[]
  /** Header logos are `sm` (16px). Collapsed tiles use `lg` so a single venue
   *  mark reads as the app icon. */
  size?: 'sm' | 'lg'
}>(), {
  size: 'sm'
})

const { buildRows } = useWidgetConnectionRows()
const { hydrateFor } = useWidgetConnections()

const LOGO = { sm: 'size-4', lg: 'size-6' } as const
const GLOBE = { sm: 'size-2.5', lg: 'size-3.5' } as const
const CHIP = { sm: 'h-4 text-[9px] px-1', lg: 'h-6 text-[10px] px-1.5' } as const
const logoClass = computed(() => LOGO[props.size])
const globeClass = computed(() => GLOBE[props.size])
const chipClass = computed(() => CHIP[props.size])
// A tile is only ~92px wide — keep the cluster to a couple of marks so the
// title below still has room.
const MAX_VISIBLE = computed(() => (props.size === 'lg' ? 3 : 5))

// Active code per widget. Loaded on mount and whenever the widget set changes so
// the static scan has something to read even for members whose iframe isn't
// mounted (an inactive group tab). Reloaded when the pointer enters the cluster so
// a regeneration is reflected right before the user hovers a detail. Cheap IDB
// reads.
const codes = ref<Record<string, string>>({})
// First load settled — the default-slot fallback (tile cube icon) must wait for
// this, or a connected widget flashes the cube for a frame before logos arrive.
const ready = ref(false)

async function loadCodes() {
  const entries = await Promise.all(
    // scannableCode, not `.code`: the popover's static half must see a `provider:` literal
    // or a raw fetch wherever it lives in the tree, not only in the entry module.
    props.widgets.map(async (w) => [w.id, scannableCode(await getActiveVersion(w.id))] as const)
  )
  codes.value = Object.fromEntries(entries)
  // Seed the venue list from the record too. Runtime usage only exists once a widget has
  // actually issued a request, so after a reload — or on a device that has never run this
  // widget — the popover previously fell back to the static code scan alone, which misses every
  // call that lets the host pick the venue.
  await Promise.all(props.widgets.map((w) => hydrateFor(w.id)))
  ready.value = true
}

watch(() => props.widgets.map((w) => w.id).join('|'), loadCodes, { immediate: true })

// Merge every widget's rows: one logo per distinct venue (unioning the accounts
// each member connects through) plus a single merged custom entry. Reactive —
// re-runs when runtime usage or stored connections change (buildRows reads both)
// and when codes reload.
const merged = computed<WidgetConnectionRows>(() => {
  const byVenue = new Map<string, VenueRow>()
  // Public endpoints, by host: a widget reading three paths off one API is wired to
  // ONE thing, and the header has room for the host, not for a URL list.
  const byApi = new Map<string, ScannedOpenApi>()
  const hosts = new Set<string>()
  let hasCustom = false

  for (const w of props.widgets) {
    const rows = buildRows(w.id, codes.value[w.id] ?? '')
    for (const v of rows.venues) {
      const existing = byVenue.get(v.venueId)
      if (!existing) {
        byVenue.set(v.venueId, { ...v, connections: [...v.connections] })
        continue
      }
      const seen = new Set(existing.connections.map((c) => c.id))
      for (const c of v.connections) if (!seen.has(c.id)) existing.connections.push(c)
      existing.keyless = existing.keyless || v.keyless
    }
    for (const a of rows.openApis) if (!byApi.has(a.host)) byApi.set(a.host, a)
    if (rows.custom) {
      hasCustom = true
      for (const h of rows.custom.hosts) hosts.add(h)
    }
  }

  return {
    venues: [...byVenue.values()],
    openApis: [...byApi.values()],
    custom: hasCustom ? { hosts: [...hosts] } : null
  }
})

// A flat, ordered list of display units (venues, then the custom globe) so the
// overflow split treats them uniformly.
type Unit =
  | { key: string; type: 'venue'; venue: VenueRow }
  | { key: string; type: 'api'; apis: ScannedOpenApi[] }
  | { key: string; type: 'custom'; custom: NonNullable<WidgetConnectionRows['custom']> }

const units = computed<Unit[]>(() => {
  const list: Unit[] = merged.value.venues.map((v) => ({ key: v.venueId, type: 'venue', venue: v }))
  // ONE globe for every public endpoint, not one per host: these have no logo to tell
  // them apart, so a row of identical globes in a header would be noise. The popover
  // names them.
  if (merged.value.openApis.length) list.push({ key: '__apis__', type: 'api', apis: merged.value.openApis })
  if (merged.value.custom) list.push({ key: '__custom__', type: 'custom', custom: merged.value.custom })
  return list
})

// Keep the header tidy: past a small count, collapse the tail behind a "+N" chip
// whose hover popover lists the remainder.
const visible = computed(() => {
  const max = MAX_VISIBLE.value
  return units.value.length <= max ? units.value : units.value.slice(0, max - 1)
})
const overflow = computed(() => {
  const max = MAX_VISIBLE.value
  return units.value.length <= max ? [] : units.value.slice(max - 1)
})
const overflowVenues = computed(() => overflow.value.flatMap((u) => (u.type === 'venue' ? [u.venue] : [])))
const overflowApis = computed(() => overflow.value.flatMap((u) => (u.type === 'api' ? u.apis : [])))
const overflowCustom = computed(() => {
  const unit = overflow.value.find((u) => u.type === 'custom')
  return unit?.type === 'custom' ? unit.custom : null
})

const popoverContent = { side: 'bottom' as const, align: 'start' as const, sideOffset: 6 }

/** Venue needs an account the user hasn't connected — flag the logo so the
 *  missing connection is visible without hovering (detail + connect CTA live in
 *  the popover's WidgetConnectionsList). */
function isMissing(v: VenueRow): boolean {
  return !v.keyless && v.connections.length === 0
}
</script>

<template>
  <div
    v-if="units.length"
    class="flex shrink-0 items-center justify-center gap-0.5"
    :aria-label="$t('widget.connections.title')"
    @pointerenter="loadCodes"
    @pointerdown.stop
  >
    <UPopover
      v-for="u in visible"
      :key="u.key"
      mode="hover"
      enable-touch
      :open-delay="200"
      :close-delay="100"
      :content="popoverContent"
      :ui="{ content: 'w-60 p-2' }"
    >
      <!-- Venue logo, or a globe for custom fetches. -->
      <span v-if="u.type === 'venue'" class="relative flex shrink-0" :class="logoClass">
        <span
          class="flex items-center justify-center overflow-hidden rounded-sm"
          :class="[
            logoClass,
            u.venue.venue?.logoUrl
              ? u.venue.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
              : 'bg-elevated'
          ]"
        >
          <img
            v-if="u.venue.venue?.logoUrl"
            :src="u.venue.venue.logoUrl"
            :alt="u.venue.name"
            class="size-full"
            :class="u.venue.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-px'"
          >
          <span v-else class="font-semibold text-muted" :class="size === 'lg' ? 'text-xs' : 'text-[9px]'">{{ u.venue.name.charAt(0) }}</span>
        </span>
        <span
          v-if="isMissing(u.venue)"
          class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning"
        />
      </span>
      <!-- A public endpoint the widget reads through the keyless proxy. It WORKS —
           unlike the blocked custom fetch below, which is why the two do not share a
           mark. -->
      <span
        v-else-if="u.type === 'api'"
        class="flex shrink-0 items-center justify-center rounded-sm bg-elevated"
        :class="logoClass"
      >
        <UIcon name="i-lucide-globe" class="text-muted" :class="globeClass" />
      </span>
      <span
        v-else
        class="flex shrink-0 items-center justify-center rounded-sm bg-elevated"
        :class="logoClass"
      >
        <UIcon name="i-lucide-unplug" class="text-error" :class="globeClass" />
      </span>

      <template #content>
        <WidgetsConnectionsList
          :venues="u.type === 'venue' ? [u.venue] : []"
          :open-apis="u.type === 'api' ? u.apis : []"
          :custom="u.type === 'custom' ? u.custom : null"
        />
      </template>
    </UPopover>

    <!-- Overflow: everything past the cap, revealed on hover. -->
    <UPopover
      v-if="overflow.length"
      mode="hover"
      enable-touch
      :open-delay="200"
      :close-delay="100"
      :content="popoverContent"
      :ui="{ content: 'w-64 p-2' }"
    >
      <span
        class="relative flex shrink-0 items-center rounded-sm bg-elevated font-semibold text-muted"
        :class="chipClass"
      >
        +{{ overflow.length }}
        <span
          v-if="overflowVenues.some(isMissing)"
          class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning"
        />
      </span>

      <template #content>
        <WidgetsConnectionsList :venues="overflowVenues" :open-apis="overflowApis" :custom="overflowCustom" />
      </template>
    </UPopover>
  </div>
  <!-- Empty: callers that need a glyph when there are no venues (collapsed
       tiles) pass one as the default slot. Wait for the first code load so a
       connected widget doesn't flash that glyph before its logos resolve.
       The header leaves this empty. -->
  <slot v-else-if="ready" />
</template>
