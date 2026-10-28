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
import { computed, onMounted, ref } from 'vue'
import { PROVIDERS } from '~/connections'
import { getCatalog, PUBLIC_APIS_VENUE_ID, type CatalogVenue } from '~/connections/connectionCatalog'
import {
  filterPublicApis,
  loadPublicApiDirectory,
  publicApiPinId,
  type PublicApi
} from '~/connections/publicApiDirectory'
import { isUrlPin, parseWidgetUrl, urlPinHost, urlPinId, urlPinUrl } from '~/connections/urlPin'
import { useConnections } from '~/composables/connections/useConnections'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'

const props = defineProps<{ selected: string[]; /** Pre-filled search (the composer's /connect <query>). */ initialQuery?: string }>()
const emit = defineEmits<{ toggle: [venueId: string]; connect: [venueId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { connectionsForVenue } = useConnections()
const { openVenueConnector } = useVenueConnectorLink()

const query = ref(props.initialQuery ?? '')

// The keyless Public APIs directory (~700 entries) used to be ONE row here — the
// `public_apis` venue — which meant "use the holidays API" was a thing the user could
// see the app owned and still not point at. The list is loaded on open (the JSON is
// ~150KB, memoized across mounts) and searched alongside the venues, so one search box
// answers "what can this widget call?" over both.
const publicApis = ref<PublicApi[]>([])
onMounted(() => {
  loadPublicApiDirectory()
    .then((dir) => { publicApis.value = dir.apis })
    .catch(() => { /* the venues alone still make a usable picker */ })
})

/** Directory rows shown at once. The whole directory in one popover is unusable, so
 *  it stays a search surface: type, and the matches come to the top. */
const API_LIMIT = 24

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
// AI-provider keys (the AI tab) never belong: they are model credentials, not data.
const allVenues = computed<PickerVenue[]>(() =>
  getCatalog()
    .filter((v) => v.available && v.kind !== 'ai' && (v.kind !== 'service' || PROVIDERS[v.id]?.requiresKey === false))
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
 *  a saved credential, venues that need none, then the ones that want a key first.
 *  A pinned venue is lifted to the top of its own bucket, so what this conversation
 *  already carries is never somewhere down a 76-row list. */
const groups = computed(() => {
  const connected: PickerVenue[] = []
  const keyless: PickerVenue[] = []
  const needsKey: PickerVenue[] = []
  for (const v of filtered.value) {
    if (v.connectionCount > 0) connected.push(v)
    else if (v.keyless) keyless.push(v)
    else needsKey.push(v)
  }
  const order = (a: PickerVenue, b: PickerVenue) => {
    const pinned = Number(isSelected(b.id)) - Number(isSelected(a.id))
    return pinned || a.name.localeCompare(b.name)
  }
  return [
    { key: 'connected', label: t('widget.chat.connections.groupConnected'), venues: connected.sort(order) },
    { key: 'keyless', label: t('widget.chat.connections.groupKeyless'), venues: keyless.sort(order) },
    { key: 'needsKey', label: t('widget.chat.connections.groupNeedsKey'), venues: needsKey.sort(order) }
  ].filter((g) => g.venues.length)
})

/** Directory matches for the current search — pinned entries first so they stay
 *  visible (and un-pinnable) once the search box moves on. */
const apiMatches = computed(() => {
  const matches = filterPublicApis(publicApis.value, { search: query.value })
  const pinned = matches.filter((api) => isSelected(publicApiPinId(api)))
  const rest = matches.filter((api) => !isSelected(publicApiPinId(api)))
  return { total: matches.length, rows: [...pinned, ...rest].slice(0, API_LIMIT) }
})

function isSelected(id: string): boolean {
  return props.selected.includes(id)
}

// ── a URL the catalog has never heard of ────────────────────────────────────
// The search box doubles as the URL field rather than earning a second input: what
// the user types is either a name to find or an endpoint to add, and only one of
// those can ever parse as a URL. So a paste that parses simply grows a row at the
// top, and everything else searches as before.
const typedUrl = computed(() => parseWidgetUrl(query.value))

/** URLs already pinned to this widget, newest pin last (the order they were added).
 *  Always shown, whatever the search box holds — otherwise the only way to remove
 *  one would be to retype it. */
const pinnedUrls = computed(() => props.selected.filter(isUrlPin))

/** Adding clears the box: the row it produced is gone the instant it is pinned, and
 *  leaving the URL behind would otherwise re-offer an "Add" for something already on
 *  the list. */
function onAddUrl() {
  const url = typedUrl.value
  if (!url) return
  const id = urlPinId(url)
  if (!isSelected(id)) emit('toggle', id)
  query.value = ''
}

/** Pinning a directory entry also pins the venue that owns the directory, so the turn
 *  carries the Public APIs brief (how ctx.data.http() reaches these) alongside the one
 *  API the user actually chose. Unpinning the last entry leaves the venue pinned on
 *  purpose — it is a legitimate pick on its own, and silently removing something the
 *  user can see is worse than leaving it. */
function onToggleApi(api: PublicApi) {
  const id = publicApiPinId(api)
  const wasSelected = isSelected(id)
  emit('toggle', id)
  if (!wasSelected && !isSelected(PUBLIC_APIS_VENUE_ID)) emit('toggle', PUBLIC_APIS_VENUE_ID)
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
      :placeholder="$t('widget.chat.connections.searchAll')"
      autofocus
      @keydown.enter.prevent="onAddUrl"
    />

    <div class="min-h-0 flex-1 overflow-y-auto pr-0.5">
      <!-- Any endpoint, pinned by URL. Sits above the catalog because when the user
           has pasted one, it is the only row they came for. -->
      <div v-if="typedUrl || pinnedUrls.length" class="mb-1">
        <p class="px-1 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ $t('widget.chat.connections.groupUrls') }}
        </p>
        <button
          v-if="typedUrl && !isSelected(urlPinId(typedUrl))"
          type="button"
          class="picker-row"
          @click="onAddUrl"
        >
          <span class="flex size-5 shrink-0 items-center justify-center rounded bg-elevated">
            <UIcon name="i-lucide-link-2" class="size-3 text-primary" />
          </span>
          <span class="min-w-0 flex-1 text-left">
            <span class="block truncate text-[11.5px] font-medium text-highlighted">
              {{ $t('widget.chat.connections.addUrl') }}
            </span>
            <span class="block truncate text-[10px] text-dimmed">{{ typedUrl }}</span>
          </span>
          <UIcon name="i-lucide-plus-circle" class="size-3.5 shrink-0 text-primary" />
        </button>

        <button
          v-for="id in pinnedUrls"
          :key="id"
          type="button"
          class="picker-row picker-row-on"
          :aria-pressed="true"
          @click="emit('toggle', id)"
        >
          <span class="flex size-5 shrink-0 items-center justify-center rounded bg-elevated">
            <UIcon name="i-lucide-link-2" class="size-3 text-muted" />
          </span>
          <span class="min-w-0 flex-1 text-left">
            <span class="block truncate text-[11.5px] font-medium text-highlighted">{{ urlPinHost(id) }}</span>
            <span class="block truncate text-[10px] text-dimmed">{{ urlPinUrl(id) }}</span>
          </span>
          <span class="picker-tag picker-tag-open">{{ $t('widget.chat.connections.keyless') }}</span>
          <UIcon name="i-lucide-check-circle-2" class="size-3.5 shrink-0 text-primary" />
        </button>
      </div>

      <p v-if="!groups.length && !apiMatches.rows.length && !typedUrl && !pinnedUrls.length" class="px-1 py-3 text-center text-[11px] text-dimmed">
        {{ $t('widget.chat.connections.noMatches') }}
      </p>

      <div v-for="group in groups" :key="group.key" class="mb-1 last:mb-0">
        <p class="px-1 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ group.label }}
          <span class="picker-count">{{ group.venues.length }}</span>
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
          <UTooltip
            v-else
            :text="$t('widget.chat.connections.addKeyHint')"
          >
            <span
              class="picker-tag picker-tag-warn"
              role="button"
              tabindex="0"
              @click.stop="onConnect(v.id)"
              @keydown.enter.stop="onConnect(v.id)"
              @keydown.space.prevent.stop="onConnect(v.id)"
            >
              {{ $t('widget.chat.connections.needsKey') }}
            </span>
          </UTooltip>

          <UIcon
            :name="isSelected(v.id) ? 'i-lucide-check-circle-2' : 'i-lucide-circle'"
            class="size-3.5 shrink-0"
            :class="isSelected(v.id) ? 'text-primary' : 'text-dimmed/50'"
          />
        </button>
      </div>

      <!-- The keyless directory: ~700 free, no-credential APIs the widget runtime can
           call. Searched by the same box as the venues above, because from where the
           user stands they are the same question. -->
      <div v-if="apiMatches.rows.length" class="mb-1 last:mb-0">
        <p class="px-1 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ $t('widget.chat.connections.groupPublicApis') }}
          <span class="picker-count">{{ apiMatches.total }}</span>
        </p>
        <UTooltip
          v-for="api in apiMatches.rows"
          :key="api.name"
          :text="api.description"
        >
          <button
            type="button"
            class="picker-row"
            :class="{ 'picker-row-on': isSelected(publicApiPinId(api)) }"
            :aria-pressed="isSelected(publicApiPinId(api))"
            @click="onToggleApi(api)"
          >
          <span class="flex size-5 shrink-0 items-center justify-center rounded bg-elevated">
            <UIcon name="i-lucide-globe" class="size-3 text-muted" />
          </span>

          <span class="min-w-0 flex-1 text-left">
            <span class="block truncate text-[11.5px] font-medium text-highlighted">{{ api.name }}</span>
            <span class="block truncate text-[10px] text-dimmed">{{ api.description }}</span>
          </span>

          <span class="picker-tag picker-tag-open">{{ $t('widget.chat.connections.keyless') }}</span>

          <UIcon
            :name="isSelected(publicApiPinId(api)) ? 'i-lucide-check-circle-2' : 'i-lucide-circle'"
            class="size-3.5 shrink-0"
            :class="isSelected(publicApiPinId(api)) ? 'text-primary' : 'text-dimmed/50'"
          />
          </button>
        </UTooltip>

        <!-- Never silently truncate: say what the search is hiding. -->
        <p v-if="apiMatches.total > apiMatches.rows.length" class="px-1 py-1 text-[10px] text-dimmed">
          {{ $t('widget.chat.connections.moreApis', { count: apiMatches.total - apiMatches.rows.length }) }}
        </p>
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

/** How many rows a group holds — the directory's count is the one that matters
 *  (it says the search reached 700 APIs, not the 24 on screen). */
.picker-count {
  margin-left: 0.25rem;
  font-weight: 500;
  opacity: 0.7;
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
