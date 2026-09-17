<script setup lang="ts">
// Presentational list of one widget's data sources (venue logo + name + account
// status, the public API hosts it reads keylessly, the endpoints the user added by
// URL, and a BLOCKED-egress warning for non-bridge fetches). Rendered as
// the hover detail behind each header connection logo (WidgetConnectionsIcons) —
// a single venue per popover, or the merged remainder behind the "+N" overflow.
import type { VenueRow, WidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'
import type { ScannedOpenApi } from '~/connections/scanWidgetCode'
import { urlPinHost, urlPinUrl } from '~/connections/urlPin'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'

withDefaults(
  defineProps<{
    venues: VenueRow[]
    /** Public endpoints read through the keyless ctx.data.http()/asset() proxy — no
     *  venue, no key, no account, so they carry only a host. */
    openApis?: ScannedOpenApi[]
    custom: WidgetConnectionRows['custom']
    /** `url:` pin ids the user added to this widget (see ~/connections/urlPin). */
    addedUrls?: string[]
  }>(),
  { openApis: () => [], addedUrls: () => [] }
)

// A blocked host is one CLICK from becoming an added endpoint — the host is already
// known, so there is nothing to type, and the popover stays a popover rather than
// growing a form. The parent owns the pin because it owns the widget ids.
const emit = defineEmits<{ addUrl: [host: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { openVenueConnector } = useVenueConnectorLink()
</script>

<template>
  <ul class="flex flex-col gap-0.5">
    <li v-for="row in venues" :key="row.venueId" class="rounded-md p-1.5 bg-elevated/50">
      <div class="flex items-center gap-2">
        <span
          class="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded"
          :class="row.venue?.logoUrl
            ? row.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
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
        <div v-else-if="!row.connections.length" class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-warning">{{ $t('widget.connections.notConnected') }}</span>
          <UButton
            :label="$t('widget.connections.connect')"
            icon="i-lucide-plug"
            color="warning"
            variant="soft"
            size="3xs"
            @click="openVenueConnector(row.venueId)"
          />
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

    <!-- A public API the widget reads through ctx.data.http(). Unlike the blocked row
         below, this WORKS — it is the sanctioned way to read an endpoint the connector
         registry does not cover — so it is presented as an ordinary data source whose
         name happens to be a hostname. -->
    <li v-for="api in openApis" :key="`api:${api.host}`" class="rounded-md p-1.5 bg-elevated/50">
      <div class="flex items-center gap-2">
        <span class="flex size-6 shrink-0 items-center justify-center rounded bg-elevated">
          <UIcon name="i-lucide-globe" class="size-3.5 text-muted" />
        </span>
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">{{ api.host }}</span>
      </div>
      <div class="mt-1 pl-8 text-[11px] text-dimmed">
        {{ $t('widget.connections.publicApi') }}
      </div>
    </li>

    <!-- An endpoint the USER added by URL. Not derived from the code — this is the row
         that exists BEFORE the build that uses it, which is the whole point: a source
         you can attach to a widget that already exists. -->
    <li v-for="id in addedUrls" :key="id" class="rounded-md p-1.5 bg-elevated/50">
      <div class="flex items-center gap-2">
        <span class="flex size-6 shrink-0 items-center justify-center rounded bg-elevated">
          <UIcon name="i-lucide-link-2" class="size-3.5 text-primary" />
        </span>
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">{{ urlPinHost(id) }}</span>
      </div>
      <div class="mt-1 pl-8">
        <div class="truncate text-[11px] text-dimmed">{{ urlPinUrl(id) }}</div>
        <div class="text-[11px] text-dimmed">{{ t('widget.connections.addedUrl') }}</div>
      </div>
    </li>

    <!-- A direct fetch/WebSocket in the widget's code. This used to be presented as a
         working data source ("Custom source — this widget fetches its own data"), which was
         the opposite of the truth: the sandbox sets connect-src 'none', so those calls always
         fail. The row reassured the user at exactly the moment their widget was broken, and
         PostCard showed the same chip to everyone browsing the published widget. It is an
         ERROR, and it names the fix (ctx.data.http). -->
    <li v-if="custom" class="rounded-md p-1.5 bg-error/10 ring-1 ring-inset ring-error/30">
      <div class="flex items-center gap-2">
        <span class="flex size-6 shrink-0 items-center justify-center rounded bg-elevated">
          <UIcon name="i-lucide-unplug" class="size-3.5 text-error" />
        </span>
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-error">
          {{ t('widget.connections.customBlocked') }}
        </span>
      </div>
      <div class="mt-1 flex flex-col gap-0.5 pl-8">
        <template v-if="custom.hosts.length">
          <div v-for="h in custom.hosts" :key="h" class="flex items-center justify-between gap-2">
            <span class="min-w-0 truncate text-[11px] text-muted line-through">{{ h }}</span>
            <UTooltip :text="t('widget.connections.addUrlHint')">
              <UButton
                :label="t('widget.connections.addUrlAction')"
                icon="i-lucide-link-2"
                color="error"
                variant="soft"
                size="3xs"
                @click="emit('addUrl', h)"
              />
            </UTooltip>
          </div>
        </template>
        <div class="text-[11px] text-dimmed">
          {{ t('widget.connections.customBlockedHint') }}
        </div>
      </div>
    </li>
  </ul>
</template>
