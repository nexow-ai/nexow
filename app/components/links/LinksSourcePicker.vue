<script setup lang="ts">
// Square-card picker unifying data Connections, Bots and Agents behind one search +
// kind-filter surface. Connections reuse ChatConnectionsPicker's data logic (catalog
// filtered to available + keyless-service venues, connected/keyless/needs-key status)
// restyled as cards instead of list rows; Bots/Agents are new here — until this,
// nothing in the widget editor could discover them at all, even though any widget's
// generated code can already listen with ctx.on('bot:<id>')/ctx.on('agent:<id>')
// (see useBotSignals.ts).
//
// Unlike the widget picker, a card click here STAGES the pick (toggle, not
// navigate) — the parent owns the staged list and the actual AI rebuild, so
// browsing several sources in a row costs one rebuild, not several.
import { computed, onMounted, ref } from 'vue'
import { PROVIDERS } from '~/connections'
import { getCatalog } from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'
import { useBots } from '~/composables/bots/useBots'
import { useAgents } from '~/composables/agents/useAgents'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'
import type { AttachmentKind, StagedAttachment } from '~/widgets/db/attachmentDb'

interface SourceCard {
  kind: AttachmentKind
  id: string
  label: string
  sublabelKey?: string
  icon: string
  logoUrl?: string
  accent?: string
}

const props = defineProps<{ staged: StagedAttachment[] }>()
const emit = defineEmits<{ toggle: [StagedAttachment] }>()

const { t } = useI18n({ useScope: 'global' })
const { connectionsForVenue } = useConnections()
const { openVenueConnector } = useVenueConnectorLink()
const botsStore = useBots()
const agentsStore = useAgents()
onMounted(() => {
  void botsStore.load()
  void agentsStore.load()
})

const filterKind = ref<'all' | AttachmentKind>('all')
const query = ref('')

function isStaged(kind: AttachmentKind, id: string): boolean {
  return props.staged.some((s) => s.kind === kind && s.targetId === id)
}

const connectionCards = computed<SourceCard[]>(() =>
  getCatalog()
    .filter((v) => v.available && (v.kind !== 'service' || PROVIDERS[v.id]?.requiresKey === false))
    .map((v) => ({
      kind: 'connection' as const,
      id: v.id,
      label: v.name,
      sublabelKey: connectionsForVenue(v.id).length
        ? 'widget.chat.connections.connected'
        : PROVIDERS[v.id]?.requiresKey === false
          ? 'widget.chat.connections.keyless'
          : 'widget.chat.connections.needsKey',
      icon: 'i-lucide-plug',
      logoUrl: v.logoUrl ?? undefined
    }))
)

const botCards = computed<SourceCard[]>(() =>
  botsStore.bots.value.map((b) => ({ kind: 'bot' as const, id: b.id, label: b.title, icon: 'i-lucide-bot' }))
)

const agentCards = computed<SourceCard[]>(() =>
  agentsStore.agents.value.map((a) => ({ kind: 'agent' as const, id: a.id, label: a.name, icon: a.icon, accent: a.accent }))
)

const allCards = computed<SourceCard[]>(() => [...connectionCards.value, ...botCards.value, ...agentCards.value])

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return allCards.value.filter((c) => {
    if (filterKind.value !== 'all' && c.kind !== filterKind.value) return false
    return !q || c.label.toLowerCase().includes(q)
  })
})

const FILTERS: { key: 'all' | AttachmentKind, labelKey: string }[] = [
  { key: 'all', labelKey: 'links.filterAll' },
  { key: 'connection', labelKey: 'links.filterConnections' },
  { key: 'bot', labelKey: 'links.filterBots' },
  { key: 'agent', labelKey: 'links.filterAgents' }
]

function onCardClick(card: SourceCard) {
  emit('toggle', { kind: card.kind, targetId: card.id, label: card.label })
}

function needsKey(card: SourceCard): boolean {
  return card.kind === 'connection' && card.sublabelKey === 'widget.chat.connections.needsKey'
}

const gridEl = ref<HTMLElement | null>(null)
const { columns } = useGridColumns(gridEl, { minCardPx: 78, gapPx: 6 })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2">
    <div class="flex items-center gap-1.5">
      <UInput
        v-model="query"
        size="xs"
        icon="i-lucide-search"
        class="min-w-0 flex-1"
        :placeholder="t('links.searchSources')"
      />
    </div>
    <div class="flex flex-wrap gap-1">
      <button
        v-for="f in FILTERS"
        :key="f.key"
        type="button"
        class="filter-chip"
        :class="{ 'filter-chip-on': filterKind === f.key }"
        @click="filterKind = f.key"
      >
        {{ t(f.labelKey) }}
      </button>
    </div>

    <div v-if="!allCards.length" class="px-1 py-4 text-center text-xs text-dimmed">
      {{ t('widget.chat.connections.noMatches') }}
    </div>

    <div v-else ref="gridEl" class="min-h-0 flex-1 overflow-y-auto pr-0.5">
      <p v-if="!filtered.length" class="px-1 py-3 text-center text-[11px] text-dimmed">
        {{ t('widget.chat.connections.noMatches') }}
      </p>
      <div v-else class="grid gap-1.5" :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }">
        <button
          v-for="card in filtered"
          :key="`${card.kind}:${card.id}`"
          type="button"
          class="source-tile group relative flex aspect-square w-full min-w-0 flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border bg-elevated/40 px-1 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="isStaged(card.kind, card.id) ? 'source-tile-on' : 'border-default'"
          :style="card.kind === 'agent' && card.accent ? { '--n-accent': card.accent } : {}"
          :aria-pressed="isStaged(card.kind, card.id)"
          @click="onCardClick(card)"
        >
          <UIcon
            v-if="isStaged(card.kind, card.id)"
            name="i-lucide-check-circle-2"
            class="absolute right-1 top-1 size-3 text-primary"
          />
          <span
            class="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-default"
            :class="card.kind === 'agent' ? 'source-icon--agent' : ''"
          >
            <img v-if="card.logoUrl" :src="card.logoUrl" :alt="card.label" class="size-full object-contain p-0.5">
            <UIcon v-else :name="card.icon" class="size-3.5" />
          </span>
          <span class="line-clamp-2 w-full text-[9.5px] font-medium leading-tight text-highlighted">
            {{ card.label }}
          </span>
          <span
            v-if="card.sublabelKey"
            class="source-tag"
            :class="{ 'source-tag-warn': needsKey(card) }"
            role="button"
            tabindex="-1"
            @click.stop="needsKey(card) && openVenueConnector(card.id)"
          >
            {{ t(card.sublabelKey) }}
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.filter-chip {
  border-radius: 9999px;
  padding: 0.15rem 0.55rem;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--ui-text-muted);
  background: var(--ui-bg-elevated);
  transition: background 0.12s, color 0.12s;
}
.filter-chip:hover {
  background: color-mix(in oklch, var(--ui-primary) 10%, var(--ui-bg-elevated));
}
.filter-chip-on {
  background: color-mix(in oklch, var(--ui-primary) 16%, transparent);
  color: var(--ui-primary);
}

.source-tile {
  transition: background 0.12s, border-color 0.12s;
}
.source-tile:hover {
  background: var(--ui-bg-elevated);
}
.source-tile-on {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 8%, transparent);
}

.source-icon--agent {
  border-color: color-mix(in oklch, var(--n-accent, var(--ui-secondary)) 55%, transparent);
  color: var(--n-accent, var(--ui-secondary));
}

.source-tag {
  border-radius: 9999px;
  padding: 0.02rem 0.3rem;
  font-size: 8.5px;
  font-weight: 600;
  color: var(--ui-text-dimmed);
  background: var(--ui-bg-elevated);
}
.source-tag-warn {
  color: var(--ui-warning);
  background: color-mix(in oklch, var(--ui-warning) 15%, transparent);
  cursor: pointer;
}
</style>
