<script setup lang="ts">
// Account → Usage: the AI accounting history, grouped by feature area. A sub-tab
// bar splits the history into Widgets / Backends / Copilot / Phones; each area shows
// its own lifetime totals then one row per generation, newest first.
// Events are recorded by the AI composables via recordUsage(); this tab only reads.
import { eventCredits, type UsageEvent } from '~/account/usageDb'
import { addUsage, formatTokens, shortModel, zeroUsage } from '~/codegen/usage'
import { AI_BACKEND_ICON, BACKEND_ICON } from '~/widgets/apps/icons'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { useCredits } from '~/composables/account/useCredits'

const { t } = useI18n({ useScope: 'global' })
const { events, loaded, load } = useUsage()
const credits = useCredits()
onMounted(() => { void load(); void credits.load() })

// Buy-credits modal (one-time top-up).
const buyOpen = ref(false)

// Feature areas. Each rolls up one or more accounting `kind`s. Bots and agents
// folded into Backends when they became app widgets; phones stay their own area.
type UsageArea = 'widgets' | 'backends' | 'copilot' | 'phones'

// Backends: a deployed widget backend's AI calls (`widget-app`), plus the rows the
// bots and agents wrote before they were converted, plus a PC widget's metered machine
// time (`vm`) — all server-side resource spend, one tab.
const AREA_KINDS: Record<UsageArea, UsageEvent['kind'][]> = {
  widgets: ['widget', 'link', 'title', 'media'],
  backends: ['widget-app', 'bot', 'agent', 'vm'],
  copilot: ['copilot'],
  phones: ['phone']
}

const AREA_EMPTY: Record<UsageArea, string> = {
  widgets: 'account.usage.emptyWidgets',
  backends: 'account.usage.emptyBackends',
  copilot: 'account.usage.emptyCopilot',
  phones: 'account.usage.emptyPhones'
}

const area = ref<UsageArea>('widgets')

const areaItems = computed(() => [
  { value: 'widgets', label: t('account.usage.areaWidgets'), icon: 'i-lucide-box' },
  { value: 'backends', label: t('account.usage.areaBackends'), icon: BACKEND_ICON },
  { value: 'copilot', label: t('account.usage.areaCopilot'), icon: COPILOT_ICON },
  { value: 'phones', label: t('account.usage.areaPhones'), icon: 'i-lucide-smartphone' }
])

// The events + lifetime totals for the active area only.
const areaEvents = computed(() => events.value.filter(e => AREA_KINDS[area.value].includes(e.kind)))
const areaTotals = computed(() => areaEvents.value.reduce((acc, e) => addUsage(acc, e.usage), zeroUsage()))
const areaCredits = computed(() => areaEvents.value.reduce((sum, e) => sum + eventCredits(e), 0))

const KIND_ICON: Record<UsageEvent['kind'], string> = {
  widget: 'i-lucide-box',
  link: 'i-lucide-link',
  title: 'i-lucide-type',
  bot: 'i-lucide-bot',
  agent: AI_BACKEND_ICON,
  'widget-app': BACKEND_ICON,
  copilot: COPILOT_ICON,
  vm: 'i-lucide-monitor',
  phone: 'i-lucide-smartphone',
  media: 'i-lucide-image'
}

const KIND_LABEL: Record<UsageEvent['kind'], string> = {
  widget: 'account.usage.kindWidget',
  link: 'account.usage.kindLink',
  title: 'account.usage.kindTitle',
  bot: 'account.usage.kindBot',
  agent: 'account.usage.kindAgent',
  'widget-app': 'account.usage.kindBackend',
  copilot: 'account.usage.areaCopilot',
  vm: 'account.usage.kindVm',
  phone: 'account.usage.kindPhone',
  media: 'account.usage.kindMedia'
}

function kindLabel(kind: UsageEvent['kind']): string {
  return KIND_LABEL[kind]
}

function shortTime(ts: number): string {
  return new Date(ts).toLocaleString()
}
</script>

<template>
  <!-- The panel body (AccountPanel) owns scrolling; this tab is plain flow content. -->
  <div class="panel-page-sections flex flex-col gap-2">
    <!-- Live credit balance (platform mode). Hidden until loaded so anonymous /
         BYOK users, who never spend credits, don't see a scary 0. -->
    <div v-if="credits.loaded.value" class="credits-card rounded-md border border-default p-2">
      <div class="flex items-center gap-2">
        <span class="credits-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
          <UIcon name="i-lucide-coins" class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-baseline gap-1.5">
            <span class="text-lg font-bold leading-none text-highlighted">{{ formatTokens(credits.available.value) }}</span>
            <span class="text-[11px] text-muted">{{ $t('account.usage.creditsAvailable') }}</span>
          </div>
          <div class="mt-0.5 text-[10px] text-dimmed">
            {{ $t('account.usage.creditsTitle') }}
            <template v-if="credits.held.value > 0">
              · {{ $t('account.usage.creditsReserved', { n: formatTokens(credits.held.value) }) }}
            </template>
          </div>
        </div>
        <div class="flex shrink-0 flex-col items-end gap-1">
          <span class="credits-plan rounded-full px-2 py-0.5 text-[10px] font-semibold">
            {{ $t(`account.plans.items.${credits.plan.value}.name`) }}
          </span>
          <UButton
            :label="$t('account.credits.buyCredits')"
            icon="i-lucide-plus"
            color="primary"
            variant="soft"
            size="xs"
            @click="buyOpen = true"
          />
        </div>
      </div>
    </div>

    <!-- Sub-tabs: split the accounting history by feature area. -->
    <UiSegmentedControl
      fill
      :model-value="area"
      :items="areaItems"
      @update:model-value="area = $event as UsageArea"
    />

    <!-- Lifetime totals across the active area's retained history. -->
    <div class="rounded-md border border-default p-2">
      <div class="mb-1 flex items-center justify-between gap-2">
        <span class="text-xs font-medium text-muted">
          {{ $t('account.usage.generations', areaEvents.length) }}
        </span>
        <span v-if="areaCredits > 0" class="text-xs font-semibold text-highlighted">
          {{ $t('account.usage.creditsUsed', { n: formatTokens(areaCredits) }) }}
        </span>
      </div>
      <div class="grid grid-cols-3 gap-2 text-center">
        <div>
          <div class="text-sm font-semibold text-highlighted">{{ formatTokens(areaTotals.inputTokens) }}</div>
          <div class="text-[10px] text-dimmed">{{ $t('account.usage.input') }}</div>
        </div>
        <div>
          <div class="text-sm font-semibold text-highlighted">{{ formatTokens(areaTotals.outputTokens) }}</div>
          <div class="text-[10px] text-dimmed">{{ $t('account.usage.output') }}</div>
        </div>
        <div>
          <div class="text-sm font-semibold text-highlighted">{{ formatTokens(areaTotals.cacheReadTokens + areaTotals.cacheWriteTokens) }}</div>
          <div class="text-[10px] text-dimmed">{{ $t('account.usage.cache') }}</div>
        </div>
      </div>
    </div>

    <!-- Charts over the same slice the totals above describe. -->
    <AccountUsageCharts :events="areaEvents" />

    <!-- Event history for the active area, newest first. -->
    <div>
      <UiLoadingSkeleton v-if="!loaded" :rows="4" class="py-2" />
      <p v-else-if="!areaEvents.length" class="p-2 text-xs text-dimmed">
        {{ $t(AREA_EMPTY[area]) }}
      </p>
      <div
        v-for="e in areaEvents"
        :key="e.id"
        class="mb-1 rounded-md border border-default px-2 py-1.5"
      >
        <div class="flex items-center gap-1.5">
          <UIcon :name="KIND_ICON[e.kind]" class="size-3 shrink-0 text-muted" />
          <UTooltip :text="e.label" class="min-w-0 flex-1">
            <span class="block truncate text-xs text-highlighted">{{ e.label }}</span>
          </UTooltip>
          <span class="credit-pill shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold">
            {{ $t('account.usage.creditsShort', { n: formatTokens(eventCredits(e)) }) }}
          </span>
        </div>
        <div class="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-dimmed">
          <span class="truncate">{{ $t(kindLabel(e.kind)) }} · {{ shortModel(e.model) }}</span>
          <span class="shrink-0">{{ shortTime(e.time) }}</span>
        </div>
        <div class="text-[10px] text-dimmed">
          {{ $t('account.usage.input') }} {{ formatTokens(e.usage.inputTokens) }}
          · {{ $t('account.usage.output') }} {{ formatTokens(e.usage.outputTokens) }}
          <template v-if="e.usage.cacheReadTokens || e.usage.cacheWriteTokens">
            · {{ $t('account.usage.cache') }} {{ formatTokens(e.usage.cacheReadTokens + e.usage.cacheWriteTokens) }}
          </template>
        </div>
      </div>
    </div>

    <AccountBuyCreditsModal v-model:open="buyOpen" />
  </div>
</template>

<style scoped>
.credit-pill {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 22%, transparent);
}
.credits-card {
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--ui-primary) 6%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
}
.credits-ico {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 26%, transparent);
}
.credits-plan {
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-border) 90%, transparent);
}
</style>
