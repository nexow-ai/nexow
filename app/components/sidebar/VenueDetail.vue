<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import type { CatalogVenue } from '~/utils/connectionCatalog'
import type { ConnectionEnv, ConnectionScope } from '~/utils/connectionTypes'
import { PROVIDERS } from '~/utils/providers'
import { loadDoc } from '~/utils/connectionDocs'
import { useConnectors } from '~/composables/useConnectors'

// Parent re-keys this component per venue, so a fresh mount initialises the form
// from the selected venue — no per-venue reset logic needed here.
const props = defineProps<{ venue: CatalogVenue }>()
defineEmits<{ back: [] }>()

const { t } = useI18n()
const { connectionsForVenue, addConnection, removeConnection } = useConnectors()

const provider = PROVIDERS[props.venue.id]
const requiresKey = !!provider?.requiresKey
const fields = props.venue.auth?.fields ?? []
const environments = props.venue.auth?.environments ?? []
const scopes = provider?.scopes ?? (['both'] as ConnectionScope[])

const credentials = reactive<Record<string, string>>({})
for (const f of fields) credentials[f.key] = ''
const environment = ref<string>(environments[0]?.value ?? '')
const label = ref('')
const scope = ref<ConnectionScope>(scopes[0] ?? 'both')
const busy = ref(false)
const error = ref('')

const venueConnections = computed(() => connectionsForVenue(props.venue.id))

const docText = ref<string | null>(null)
onMounted(async () => {
  const path = props.venue.docs?.[0]
  if (path) docText.value = await loadDoc(path)
})

const envItems = computed(() => environments.map((e) => ({ label: e.label, value: e.value as string })))
const scopeItems = computed(() =>
  scopes.map((s) => ({
    label:
      s === 'data' ? t('connectors.detail.scopeData')
      : s === 'trading' ? t('connectors.detail.scopeTrading')
      : t('connectors.detail.scopeBoth'),
    value: s
  }))
)

async function onAdd() {
  if (requiresKey && !(credentials.apiKey ?? '').trim()) {
    error.value = t('connectors.apiKeyRequired')
    return
  }
  busy.value = true
  error.value = ''
  try {
    await addConnection(props.venue.id, {
      credentials: { ...credentials },
      environment: (environment.value || null) as ConnectionEnv,
      scope: scope.value,
      label: label.value
    })
    for (const f of fields) credentials[f.key] = ''
    label.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- Back + identity -->
    <div class="flex items-center gap-2">
      <UButton
        icon="i-lucide-chevron-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="$t('connectors.detail.close')"
        @click="$emit('back')"
      />
      <div class="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-elevated">
        <img v-if="venue.logoUrl" :src="venue.logoUrl" :alt="venue.name" class="size-full object-contain p-1">
        <span v-else class="text-sm font-semibold text-muted">{{ venue.name.charAt(0) }}</span>
      </div>
      <div class="min-w-0">
        <div class="truncate text-sm font-semibold text-highlighted">{{ venue.name }}</div>
        <div class="text-[11px] capitalize text-dimmed">{{ venue.venue_type.replace('_', ' ') }}</div>
      </div>
    </div>

    <!-- Facet chips -->
    <div class="flex flex-wrap gap-1">
      <span
        v-for="ac in venue.asset_classes"
        :key="`ac-${ac}`"
        class="rounded bg-elevated px-1.5 py-0.5 text-[10px] capitalize text-muted"
      >{{ ac.replace('_', ' ') }}</span>
      <span
        v-for="it in venue.instrument_types"
        :key="`it-${it}`"
        class="rounded bg-elevated px-1.5 py-0.5 text-[10px] capitalize text-dimmed"
      >{{ it.replace('_', ' ') }}</span>
    </div>

    <!-- Connect / status -->
    <template v-if="!venue.available">
      <div class="flex items-center gap-1.5 rounded-md bg-elevated px-2 py-1.5 text-xs text-muted">
        <UIcon name="i-lucide-clock" class="size-3.5" />
        {{ $t('connectors.detail.comingSoon') }}
      </div>
    </template>

    <template v-else-if="!requiresKey">
      <div class="flex items-center gap-1.5 rounded-md bg-success/10 px-2 py-1.5 text-xs text-success">
        <UIcon name="i-lucide-check" class="size-3.5 shrink-0" />
        {{ $t('connectors.detail.publicNoKey') }}
      </div>
    </template>

    <template v-else>
      <!-- Existing accounts -->
      <div class="flex flex-col gap-1.5">
        <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ $t('connectors.detail.yourConnections') }}
        </span>
        <p v-if="!venueConnections.length" class="px-0.5 text-[11px] text-dimmed">
          {{ $t('connectors.detail.noConnections') }}
        </p>
        <div
          v-for="(c, i) in venueConnections"
          :key="c.id"
          class="flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
        >
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="truncate text-xs font-medium text-highlighted">{{ c.label }}</span>
              <span
                v-if="c.environment"
                class="rounded px-1 py-0.5 text-[9px] font-medium uppercase"
                :class="c.environment === 'live' ? 'bg-warning/15 text-warning' : 'bg-elevated text-muted'"
              >{{ c.environment }}</span>
              <span v-if="i === 0" class="rounded bg-primary/15 px-1 py-0.5 text-[9px] text-primary">
                {{ $t('connectors.detail.default') }}
              </span>
            </div>
            <div v-if="c.accountId" class="truncate text-[10px] text-dimmed">{{ c.accountId }}</div>
          </div>
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('connectors.detail.remove')"
            @click="removeConnection(c.id)"
          />
        </div>
      </div>

      <!-- Add account form -->
      <div class="flex flex-col gap-1.5 rounded-lg border border-default p-2">
        <span class="text-[11px] font-medium text-muted">{{ $t('connectors.detail.addAccount') }}</span>
        <template v-for="f in fields" :key="f.key">
          <USelect
            v-if="f.type === 'select'"
            v-model="credentials[f.key]"
            :items="(f.options ?? []).map((o) => ({ label: o.label, value: o.value }))"
            size="xs"
            class="w-full"
          />
          <UInput
            v-else
            v-model="credentials[f.key]"
            :type="f.type === 'password' ? 'password' : 'text'"
            autocomplete="off"
            :placeholder="f.placeholder || f.label"
            size="xs"
            class="w-full"
          />
        </template>

        <USelect
          v-if="envItems.length"
          v-model="environment"
          :items="envItems"
          size="xs"
          class="w-full"
        />
        <USelect
          v-if="scopeItems.length > 1"
          v-model="scope"
          :items="scopeItems"
          size="xs"
          class="w-full"
        />
        <UInput
          v-model="label"
          :placeholder="$t('connectors.detail.labelPlaceholder')"
          size="xs"
          class="w-full"
        />

        <UButton
          :label="$t('connectors.detail.addAccount')"
          icon="i-lucide-plus"
          color="primary"
          size="xs"
          class="self-start"
          :loading="busy"
          @click="onAdd"
        />
        <p v-if="error" class="text-[11px] text-error">{{ error }}</p>
      </div>
    </template>

    <!-- Documentation -->
    <div v-if="docText" class="border-t border-default pt-2">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connectors.detail.documentation') }}
      </span>
      <ConnectionsMarkdownView :source="docText" class="mt-1" />
    </div>
  </div>
</template>
