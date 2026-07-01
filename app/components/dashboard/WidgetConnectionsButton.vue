<script setup lang="ts">
// Header button that reveals the data connections a widget is using. Merges two
// sources: the venues the runtime bridge actually resolved to (useWidgetConnections,
// accurate) and a static scan of the widget's active code (scanWidgetCode) for
// venues named before a request runs plus any custom, non-bridge fetch. A widget
// pulling its own data shows up as a "Custom source" row, so custom fetches read
// like a connection too.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { getVenue, type CatalogVenue } from '~/connectors/connectionCatalog'
import { scanWidgetCode } from '~/connectors/scanWidgetCode'
import { PROVIDERS } from '~/connectors'
import { getActiveVersion } from '~/widgets/db'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { useConnectors } from '~/composables/connections/useConnectors'

const props = defineProps<{ widgetId: string }>()

const { usageFor } = useWidgetConnections()
const { connectionsForVenue } = useConnectors()

// The widget's active code is read lazily when the popover opens (a cheap IDB
// read) and re-read on each open so a regeneration is reflected.
const open = ref(false)
const code = ref('')

// The widget body is a sandboxed iframe: clicks inside it stay in that document,
// so the popover's outside-click dismissal never sees them and it stays open.
// Focusing the iframe blurs the host window, though — close on that so a click on
// the running widget dismisses the popover like any other outside click.
function closeOnBlur() {
  open.value = false
}

watch(open, async (isOpen) => {
  if (import.meta.client) {
    if (isOpen) window.addEventListener('blur', closeOnBlur)
    else window.removeEventListener('blur', closeOnBlur)
  }
  if (isOpen) code.value = (await getActiveVersion(props.widgetId))?.code ?? ''
})

onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('blur', closeOnBlur)
})

const scan = computed(() => scanWidgetCode(code.value))

interface ConnRow {
  id: string
  label: string
  env: string | null
  status: string
}
interface VenueRow {
  venueId: string
  venue: CatalogVenue | undefined
  name: string
  keyless: boolean
  connections: ConnRow[]
}

const venueRows = computed<VenueRow[]>(() => {
  const ids = new Set<string>()
  for (const u of usageFor(props.widgetId)) ids.add(u.venueId)
  // Only trust static provider literals that name a real venue/provider.
  for (const id of scan.value.venueIds) {
    if (PROVIDERS[id] || getVenue(id)) ids.add(id)
  }

  return [...ids].map((venueId) => {
    const venue = getVenue(venueId)
    const provider = PROVIDERS[venueId]
    const conns = connectionsForVenue(venueId)
    return {
      venueId,
      venue,
      name: venue?.name ?? provider?.name ?? venueId,
      // Keyless venues (e.g. Binance public data) have no stored connection.
      keyless: !!provider && !provider.requiresKey && conns.length === 0,
      connections: conns.map((c) => ({
        id: c.id,
        label: c.label,
        env: c.environment,
        status: c.status
      }))
    }
  })
})

const custom = computed(() => scan.value.custom)
const hasAny = computed(() => venueRows.value.length > 0 || !!custom.value)
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'bottom', align: 'end' }">
    <UButton
      icon="i-lucide-cable"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :aria-label="$t('widget.connections.title')"
      :title="$t('widget.connections.title')"
      @pointerdown.stop
    />

    <template #content>
      <div class="w-64 p-2">
        <div class="mb-1.5 px-1 text-xs font-semibold text-highlighted">
          {{ $t('widget.connections.title') }}
        </div>

        <div v-if="!hasAny" class="px-1 py-2 text-xs text-dimmed">
          {{ $t('widget.connections.empty') }}
        </div>

        <ul v-else class="flex flex-col gap-0.5">
          <li v-for="row in venueRows" :key="row.venueId" class="rounded-md p-1.5 hover:bg-elevated/50">
            <div class="flex items-center gap-2">
              <span
                class="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded"
                :class="row.venue?.logoUrl
                  ? row.venue.logoFit === 'cover' ? 'bg-default' : 'bg-white'
                  : 'bg-elevated'"
              >
                <img
                  v-if="row.venue?.logoUrl"
                  :src="row.venue.logoUrl"
                  :alt="row.name"
                  class="size-full"
                  :class="row.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-0.5'"
                />
                <span v-else class="text-[10px] font-semibold text-muted">{{ row.name.charAt(0) }}</span>
              </span>
              <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">{{ row.name }}</span>
            </div>

            <div class="mt-1 flex flex-col gap-0.5 pl-8">
              <div v-if="row.keyless" class="text-[11px] text-dimmed">
                {{ $t('widget.connections.publicData') }}
              </div>
              <div v-else-if="!row.connections.length" class="text-[11px] text-warning">
                {{ $t('widget.connections.notConnected') }}
              </div>
              <div
                v-for="c in row.connections"
                :key="c.id"
                class="flex items-center gap-1.5 text-[11px] text-muted"
              >
                <span
                  class="size-1.5 shrink-0 rounded-full"
                  :class="c.status === 'active' ? 'bg-success' : c.status === 'error' ? 'bg-error' : 'bg-muted'"
                />
                <span class="truncate">{{ c.label }}</span>
                <span
                  v-if="c.env"
                  class="shrink-0 rounded bg-elevated px-1 text-[9px] font-medium uppercase tracking-wide text-dimmed"
                >{{ c.env }}</span>
              </div>
            </div>
          </li>

          <li v-if="custom" class="rounded-md p-1.5 hover:bg-elevated/50">
            <div class="flex items-center gap-2">
              <span class="flex size-6 shrink-0 items-center justify-center rounded bg-elevated">
                <UIcon name="i-lucide-globe" class="size-3.5 text-muted" />
              </span>
              <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">
                {{ $t('widget.connections.custom') }}
              </span>
            </div>
            <div class="mt-1 flex flex-col gap-0.5 pl-8">
              <template v-if="custom.hosts.length">
                <div v-for="h in custom.hosts" :key="h" class="truncate text-[11px] text-muted">{{ h }}</div>
              </template>
              <div v-else class="text-[11px] text-dimmed">
                {{ $t('widget.connections.customHint') }}
              </div>
            </div>
          </li>
        </ul>
      </div>
    </template>
  </UPopover>
</template>
