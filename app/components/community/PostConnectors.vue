<script setup lang="ts">
// What a published widget talks to (PostCard): its venues and any custom source. Chips
// beside Save / Fork in focus and panel, a logo stack under the feed stage. A venue the
// viewer hasn't connected is flagged; clicking a venue opens its connector.
import type { VenueRow } from '~/composables/widgets/useWidgetConnectionRows'

defineProps<{
  venues: VenueRow[]
  custom: { hosts: string[] } | null
  /** The feed's overlapping logos (first four) instead of named chips. */
  stack?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const { openVenueConnector } = useVenueConnectorLink()

/** Requires an account the viewer hasn't connected (keyless venues never do). */
function isMissingConnection(row: VenueRow): boolean {
  return !row.keyless && row.connections.length === 0
}
</script>

<template>
  <div
    v-if="!stack"
    class="flex min-w-0 flex-1 flex-wrap items-center gap-1"
    :aria-label="t('widget.connections.title')"
  >
    <UTooltip
      v-for="row in venues"
      :key="row.venueId"
      :text="isMissingConnection(row)
        ? t('community.artifact.connectorMissing', { name: row.name })
        : row.name"
    >
      <button
        type="button"
        class="inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] transition-colors"
        :class="isMissingConnection(row)
          ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
          : 'border-default bg-elevated/40 text-muted hover:bg-elevated'"
        @click="openVenueConnector(row.venueId)"
      >
        <span
          class="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-sm"
          :class="row.venue?.logoUrl
            ? row.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
            : 'bg-elevated'"
        >
          <img
            v-if="row.venue?.logoUrl"
            :src="row.venue.logoUrl"
            :alt="row.name"
            class="size-full"
            :class="row.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-px'"
          >
          <span v-else class="text-[8px] font-semibold text-muted">{{ row.name.charAt(0) }}</span>
        </span>
        <span class="truncate">{{ row.name }}</span>
        <UIcon
          v-if="isMissingConnection(row)"
          name="i-lucide-triangle-alert"
          class="size-3 shrink-0"
        />
      </button>
    </UTooltip>
    <UTooltip
      v-if="custom"
      :text="custom.hosts.length ? custom.hosts.join(', ') : t('widget.connections.customHint')"
    >
      <span
        class="inline-flex max-w-full items-center gap-1 rounded-full border border-default bg-elevated/40 px-1.5 py-0.5 text-[11px] text-muted"
      >
        <UIcon name="i-lucide-globe" class="size-3 shrink-0" />
        <span class="truncate">{{ t('widget.connections.custom') }}</span>
      </span>
    </UTooltip>
  </div>
  <div
    v-else
    class="flex shrink-0 items-center -space-x-1.5"
    :aria-label="t('widget.connections.title')"
  >
    <UTooltip
      v-for="row in venues.slice(0, 4)"
      :key="row.venueId"
      :text="isMissingConnection(row)
        ? t('community.artifact.connectorMissing', { name: row.name })
        : row.name"
    >
      <button
        type="button"
        class="relative flex size-6 items-center justify-center overflow-hidden rounded-full ring-2 ring-[var(--ui-bg)] transition-transform hover:z-10 hover:scale-110"
        :class="row.venue?.logoUrl
          ? row.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
          : 'bg-elevated'"
        :aria-label="row.name"
        @click="openVenueConnector(row.venueId)"
      >
        <img
          v-if="row.venue?.logoUrl"
          :src="row.venue.logoUrl"
          :alt="row.name"
          class="size-full"
          :class="row.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-0.5'"
        >
        <span v-else class="text-[9px] font-semibold text-muted">{{ row.name.charAt(0) }}</span>
        <span
          v-if="isMissingConnection(row)"
          class="absolute right-0 top-0 size-2 rounded-full bg-warning ring-1 ring-[var(--ui-bg)]"
        />
      </button>
    </UTooltip>
    <UTooltip
      v-if="custom"
      :text="custom.hosts.length ? custom.hosts.join(', ') : t('widget.connections.customHint')"
    >
      <span class="flex size-6 items-center justify-center rounded-full bg-elevated text-muted ring-2 ring-[var(--ui-bg)]">
        <UIcon name="i-lucide-globe" class="size-3.5" />
      </span>
    </UTooltip>
  </div>
</template>
