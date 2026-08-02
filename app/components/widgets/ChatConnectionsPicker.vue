<script setup lang="ts">
// The connections picker behind the widget composer's "+" button: every venue the
// app can actually build against, pickable into the conversation. A picked venue's
// notes and reference-doc tree are injected into the turn whatever the message says
// (see useWidgetChat), so "use Kalshi" works without the model having to infer it.
//
// The split the list leads with is the one that decides whether a widget can fetch
// anything at all: venues that serve public data with NO credential, versus venues
// that need an API key before they answer. A key-needing venue the user hasn't
// connected still pins (the model can write the code and label the missing
// connection), but it says so, and offers the way to fix it.
import { computed, ref } from 'vue'
import { PROVIDERS } from '~/connections'
import { getCatalog, type CatalogVenue } from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'

const props = defineProps<{ selected: string[] }>()
const emit = defineEmits<{ toggle: [venueId: string]; connect: [venueId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { connectionsForVenue } = useConnections()
const { openVenueConnector } = useVenueConnectorLink()

const query = ref('')

/** A venue as this list renders it. `keyless` is the registry adapter's own answer
 *  (requiresKey), not a catalog claim, so it can't drift from what a fetch does. */
interface PickerVenue {
  id: string
  name: string
  venue: CatalogVenue
  keyless: boolean
  connectionCount: number
}

// Only venues with a real adapter — pinning a coming-soon venue would hand the model
// docs for something it cannot call. Service venues follow providerInfo()'s rule: the
// KEYLESS ones (Open-Meteo, World Bank, Wikipedia, the Public APIs directory…) are real
// data sources a widget reaches via ctx.data.http() and belong here, while the keyed
// ones (browser tools, Guardian, FRED…) stay out — ctx.data.http() attaches no
// credentials, so a widget cannot call them even once the user has connected them.
const allVenues = computed<PickerVenue[]>(() =>
  getCatalog()
    .filter((v) => v.available && (v.kind !== 'service' || PROVIDERS[v.id]?.requiresKey === false))
    .map((v) => ({
      id: v.id,
      name: v.name,
      venue: v,
      keyless: PROVIDERS[v.id]?.requiresKey === false,
      connectionCount: connectionsForVenue(v.id).length
    }))
)

const filtered = computed<PickerVenue[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return allVenues.value
  return allVenues.value.filter((v) => v.id.toLowerCase().includes(q) || v.name.toLowerCase().includes(q))
})

/** Three buckets, in the order that answers "what can I use right now?": venues with
 *  a saved credential, venues that need none, then the ones that want a key first. */
const groups = computed(() => {
  const connected: PickerVenue[] = []
  const keyless: PickerVenue[] = []
  const needsKey: PickerVenue[] = []
  for (const v of filtered.value) {
    if (v.connectionCount > 0) connected.push(v)
    else if (v.keyless) keyless.push(v)
    else needsKey.push(v)
  }
  const byName = (a: PickerVenue, b: PickerVenue) => a.name.localeCompare(b.name)
  return [
    { key: 'connected', label: t('widget.chat.connections.groupConnected'), venues: connected.sort(byName) },
    { key: 'keyless', label: t('widget.chat.connections.groupKeyless'), venues: keyless.sort(byName) },
    { key: 'needsKey', label: t('widget.chat.connections.groupNeedsKey'), venues: needsKey.sort(byName) }
  ].filter((g) => g.venues.length)
})

function isSelected(id: string): boolean {
  return props.selected.includes(id)
}

function onConnect(venueId: string) {
  emit('connect', venueId)
  openVenueConnector(venueId)
}
</script>

<template>
  <div class="flex max-h-72 flex-col gap-1.5">
    <UInput
      v-model="query"
      size="xs"
      icon="i-lucide-search"
      :placeholder="$t('widget.chat.connections.search')"
      autofocus
    />

    <div class="min-h-0 flex-1 overflow-y-auto pr-0.5">
      <p v-if="!groups.length" class="px-1 py-3 text-center text-[11px] text-dimmed">
        {{ $t('widget.chat.connections.noMatches') }}
      </p>

      <div v-for="group in groups" :key="group.key" class="mb-1 last:mb-0">
        <p class="px-1 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ group.label }}
        </p>
        <button
          v-for="v in group.venues"
          :key="v.id"
          type="button"
          class="picker-row"
          :class="{ 'picker-row-on': isSelected(v.id) }"
          :aria-pressed="isSelected(v.id)"
          @click="emit('toggle', v.id)"
        >
          <span
            class="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded"
            :class="v.venue.logoUrl ? (v.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default') : 'bg-elevated'"
          >
            <img
              v-if="v.venue.logoUrl"
              :src="v.venue.logoUrl"
              :alt="v.name"
              class="size-full"
              :class="v.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-px'"
            >
            <span v-else class="text-[9px] font-semibold text-muted">{{ v.name.charAt(0) }}</span>
          </span>

          <span class="min-w-0 flex-1 truncate text-left text-[11.5px] font-medium text-highlighted">{{ v.name }}</span>

          <!-- What it takes to get data out of this venue. -->
          <span v-if="v.connectionCount" class="picker-tag picker-tag-ok">
            {{ v.connectionCount > 1
              ? $t('widget.chat.connections.connectedCount', { count: v.connectionCount })
              : $t('widget.chat.connections.connected') }}
          </span>
          <span v-else-if="v.keyless" class="picker-tag picker-tag-open">
            {{ $t('widget.chat.connections.keyless') }}
          </span>
          <span
            v-else
            class="picker-tag picker-tag-warn"
            role="button"
            tabindex="0"
            :title="$t('widget.chat.connections.addKeyHint')"
            @click.stop="onConnect(v.id)"
            @keydown.enter.stop="onConnect(v.id)"
            @keydown.space.prevent.stop="onConnect(v.id)"
          >
            {{ $t('widget.chat.connections.needsKey') }}
          </span>

          <UIcon
            :name="isSelected(v.id) ? 'i-lucide-check-circle-2' : 'i-lucide-circle'"
            class="size-3.5 shrink-0"
            :class="isSelected(v.id) ? 'text-primary' : 'text-dimmed/50'"
          />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.picker-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.4rem;
  border-radius: 0.375rem;
  padding: 0.25rem 0.35rem;
  cursor: pointer;
  transition: background 0.12s;
}

.picker-row:hover {
  background: var(--ui-bg-elevated);
}

.picker-row-on {
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
}

.picker-tag {
  flex-shrink: 0;
  border-radius: 9999px;
  padding: 0.05rem 0.35rem;
  font-size: 9.5px;
  font-weight: 600;
  white-space: nowrap;
}

.picker-tag-ok {
  background: color-mix(in oklch, var(--ui-success) 15%, transparent);
  color: var(--ui-success);
}

.picker-tag-open {
  background: color-mix(in oklch, var(--ui-info) 15%, transparent);
  color: var(--ui-info);
}

.picker-tag-warn {
  background: color-mix(in oklch, var(--ui-warning) 15%, transparent);
  color: var(--ui-warning);
  cursor: pointer;
}

.picker-tag-warn:hover {
  background: color-mix(in oklch, var(--ui-warning) 28%, transparent);
}
</style>
