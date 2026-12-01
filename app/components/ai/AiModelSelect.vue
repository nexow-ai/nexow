<script setup lang="ts">
// The ONE model picker every AI surface uses (Copilot, widget builder, Links, media
// generation, agents, Settings defaults). Nexow's own models come first, grouped by
// lab; then one section per model key the user added in Connectors → AI (those run on
// their own account and spend no credits). The value is a model ref (~/ai/models).
import { computed } from 'vue'
import { modelRef, nexowModels, NEXOW_SOURCE, type AiCategory } from '~/ai/models'
import { BUILDER_PROVIDER_IDS, BUILDER_PROVIDERS } from '~/codegen/builderProviders'
import { creditsFor, creditsForCostUsd } from '~/codegen/credits'
import { zeroUsage } from '~/codegen/usage'
import { useConnections } from '~/composables/connections/useConnections'

const props = withDefaults(defineProps<{
  category?: AiCategory
  size?: 'xs' | 'sm' | 'md'
  variant?: 'outline' | 'soft' | 'subtle' | 'ghost' | 'none'
}>(), { category: 'text', size: 'xs', variant: 'outline' })

const model = defineModel<string>({ required: true })

const { t } = useI18n({ useScope: 'global' })
const { connectionsForVenue } = useConnections()
const { openConnectorsTab } = useVenueConnectorLink()

/** Own-key media providers and what they generate (models fixed by the provider route). */
const MEDIA_KEY_MODELS: Record<'image' | 'video', Array<{ source: string, provider: string, id: string, label: string }>> = {
  image: [{ source: 'higgsfield', provider: 'Higgsfield', id: 'soul', label: 'Soul' }],
  video: [{ source: 'higgsfield', provider: 'Higgsfield', id: 'kling-2.5-turbo-pro', label: 'Kling 2.5 Turbo' }]
}

interface Item { label: string, value?: string, description?: string, type?: 'label' }

function cost(id: string, estUsd?: number): string {
  if (props.category === 'text') {
    const n = creditsFor({ ...zeroUsage(), outputTokens: 1000 }, id)
    return t('common.ai.perK', { n })
  }
  const n = creditsForCostUsd(estUsd ?? 0)
  return props.category === 'image' ? t('common.ai.perImage', { n }) : t('common.ai.perSecond', { n })
}

const hasKey = (venueId: string) => connectionsForVenue(venueId).some((c) => !c.credentialsUnavailable)

const groups = computed<Item[][]>(() => {
  const byVendor = new Map<string, Item[]>()
  for (const m of nexowModels(props.category)) {
    const list = byVendor.get(m.vendor) ?? [{ type: 'label', label: m.vendor }]
    list.push({ label: m.label, value: modelRef(NEXOW_SOURCE, m.id), description: cost(m.id, m.estUsd) })
    byVendor.set(m.vendor, list)
  }
  const own: Item[][] = props.category === 'text'
    ? BUILDER_PROVIDER_IDS.filter((id) => hasKey(BUILDER_PROVIDERS[id].venueId)).map((id) => [
        { type: 'label', label: t('common.ai.yourKey', { provider: BUILDER_PROVIDERS[id].label }) },
        ...BUILDER_PROVIDERS[id].models.map((m) => ({ label: m, value: modelRef(id, m), description: t('common.ai.noCredits') }))
      ])
    : MEDIA_KEY_MODELS[props.category].filter((m) => hasKey(m.source)).map((m) => [
        { type: 'label', label: t('common.ai.yourKey', { provider: m.provider }) },
        { label: m.label, value: modelRef(m.source, m.id), description: t('common.ai.noCredits') }
      ])
  return [...byVendor.values(), ...own]
})
</script>

<template>
  <USelectMenu
    v-model="model"
    :items="groups"
    value-key="value"
    label-key="label"
    description-key="description"
    :search-input="false"
    :size="size"
    :variant="variant"
    icon="i-lucide-sparkles"
    :aria-label="t('common.ai.model')"
  >
    <template #content-bottom>
      <button
        type="button"
        class="flex w-full items-center gap-1.5 border-t border-default px-2.5 py-1.5 text-left text-[11px] text-muted hover:text-highlighted"
        @click="openConnectorsTab('ai')"
      >
        <UIcon name="i-lucide-key-round" class="size-3" />
        {{ t('common.ai.addKey') }}
      </button>
    </template>
  </USelectMenu>
</template>
