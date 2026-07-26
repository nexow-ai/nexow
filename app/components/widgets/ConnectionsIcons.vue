<script setup lang="ts">
// Leading cluster of connection logos, shown BEFORE a widget/group title in the
// header. Each logo is a venue the widget's runtime resolved to, or that its code
// statically names; hovering a logo reveals that venue's connection detail (the
// account it reads from / sends to, plus env + status). A trailing globe covers
// any custom, non-bridge fetch. Replaces the old right-side "connections" popover
// button — connections now read inline with the title.
//
// Same data model as the old button: buildRows merges runtime usage
// (useWidgetConnections, accurate) with a static scan of the active code
// (scanWidgetCode, covers venues named before a request runs + custom fetches),
// and WidgetConnectionsList renders the hover detail.
import { computed, ref, watch } from 'vue'
import { getActiveVersion } from '~/widgets/db'
import { useWidgetConnectionRows, type VenueRow, type WidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'

const props = defineProps<{ widgets: { id: string; title: string }[] }>()

const { buildRows } = useWidgetConnectionRows()
const { hydrateFor } = useWidgetConnections()

// Active code per widget. Loaded on mount and whenever the widget set changes so
// the static scan has something to read even for members whose iframe isn't
// mounted (an inactive group tab). Reloaded when the pointer enters the cluster so
// a regeneration is reflected right before the user hovers a detail. Cheap IDB
// reads.
const codes = ref<Record<string, string>>({})

async function loadCodes() {
  const entries = await Promise.all(
    props.widgets.map(async (w) => [w.id, (await getActiveVersion(w.id))?.code ?? ''] as const)
  )
  codes.value = Object.fromEntries(entries)
  // Seed the venue list from the record too. Runtime usage only exists once a widget has
  // actually issued a request, so after a reload — or on a device that has never run this
  // widget — the popover previously fell back to the static code scan alone, which misses every
  // call that lets the host pick the venue.
  await Promise.all(props.widgets.map((w) => hydrateFor(w.id)))
}

watch(() => props.widgets.map((w) => w.id).join('|'), loadCodes, { immediate: true })

// Merge every widget's rows: one logo per distinct venue (unioning the accounts
// each member connects through) plus a single merged custom entry. Reactive —
// re-runs when runtime usage or stored connections change (buildRows reads both)
// and when codes reload.
const merged = computed<WidgetConnectionRows>(() => {
  const byVenue = new Map<string, VenueRow>()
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
    if (rows.custom) {
      hasCustom = true
      for (const h of rows.custom.hosts) hosts.add(h)
    }
  }

  return {
    venues: [...byVenue.values()],
    custom: hasCustom ? { hosts: [...hosts] } : null
  }
})

// A flat, ordered list of display units (venues, then the custom globe) so the
// overflow split treats them uniformly.
type Unit =
  | { key: string; type: 'venue'; venue: VenueRow }
  | { key: string; type: 'custom'; custom: NonNullable<WidgetConnectionRows['custom']> }

const units = computed<Unit[]>(() => {
  const list: Unit[] = merged.value.venues.map((v) => ({ key: v.venueId, type: 'venue', venue: v }))
  if (merged.value.custom) list.push({ key: '__custom__', type: 'custom', custom: merged.value.custom })
  return list
})

// Keep the header tidy: past a small count, collapse the tail behind a "+N" chip
// whose hover popover lists the remainder.
const MAX_VISIBLE = 5
const visible = computed(() => (units.value.length <= MAX_VISIBLE ? units.value : units.value.slice(0, MAX_VISIBLE - 1)))
const overflow = computed(() => (units.value.length <= MAX_VISIBLE ? [] : units.value.slice(MAX_VISIBLE - 1)))
const overflowVenues = computed(() => overflow.value.flatMap((u) => (u.type === 'venue' ? [u.venue] : [])))
const overflowCustom = computed(() => overflow.value.find((u) => u.type === 'custom')?.custom ?? null)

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
    class="flex shrink-0 items-center gap-0.5"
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
      <span v-if="u.type === 'venue'" class="relative flex size-4 shrink-0">
        <span
          class="flex size-4 items-center justify-center overflow-hidden rounded-sm"
          :class="u.venue.venue?.logoUrl
            ? u.venue.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
            : 'bg-elevated'"
        >
          <img
            v-if="u.venue.venue?.logoUrl"
            :src="u.venue.venue.logoUrl"
            :alt="u.venue.name"
            class="size-full"
            :class="u.venue.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-px'"
          >
          <span v-else class="text-[9px] font-semibold text-muted">{{ u.venue.name.charAt(0) }}</span>
        </span>
        <span
          v-if="isMissing(u.venue)"
          class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning"
        />
      </span>
      <span v-else class="flex size-4 shrink-0 items-center justify-center rounded-sm bg-elevated">
        <UIcon name="i-lucide-globe" class="size-2.5 text-muted" />
      </span>

      <template #content>
        <WidgetsConnectionsList
          :venues="u.type === 'venue' ? [u.venue] : []"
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
      <span class="relative flex h-4 shrink-0 items-center rounded-sm bg-elevated px-1 text-[9px] font-semibold text-muted">
        +{{ overflow.length }}
        <span
          v-if="overflowVenues.some(isMissing)"
          class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning"
        />
      </span>

      <template #content>
        <WidgetsConnectionsList :venues="overflowVenues" :custom="overflowCustom" />
      </template>
    </UPopover>
  </div>
</template>
