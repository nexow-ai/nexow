<script setup lang="ts">
// Square-card picker for data Connections, Bots and Agents. Until this existed
// nothing in the widget editor could discover a bot or an agent at all, even though
// any widget's generated code can already listen with ctx.on('bot:<id>') /
// ctx.on('agent:<id>') (see useBotSignals.ts).
//
// Cards arrive already filtered and ordered (useLinkInventory: your connected venues
// first, then keyless ones, then the rest, followed by bots and agents); this
// component groups them by kind and renders them. Search and the kind filter live in
// the parent so one query covers widgets and sources alike.
//
// Unlike the widget picker, a card click here STAGES the pick (toggle, not
// navigate) — the parent owns the staged list and the actual AI rebuild, so
// browsing several sources in a row costs one rebuild, not several.
import { computed, ref } from 'vue'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'
import type { LinkSourceCard } from '~/composables/links/useLinkInventory'
import type { AttachmentKind, StagedAttachment } from '~/widgets/db/attachmentDb'

const props = defineProps<{
  cards: LinkSourceCard[]
  staged: StagedAttachment[]
  /** `kind:targetId` of what this widget is ALREADY attached to. An attachment is
   *  upserted on that pair, so re-staging one refreshes the existing row rather than
   *  adding a second — the badge says so before the rebuild is paid for. */
  attachedKeys?: string[]
}>()
const emit = defineEmits<{ toggle: [StagedAttachment] }>()

const { t } = useI18n({ useScope: 'global' })
const { openVenueConnector } = useVenueConnectorLink()

const STATUS_KEY: Record<LinkSourceCard['status'], string | null> = {
  connected: 'widget.chat.connections.connected',
  keyless: 'widget.chat.connections.keyless',
  needsKey: 'widget.chat.connections.needsKey',
  // Bots and agents you own are always usable — a tag saying so is noise.
  ready: null
}

const KIND_ORDER: { kind: AttachmentKind, labelKey: string }[] = [
  { kind: 'connection', labelKey: 'links.filterConnections' },
  { kind: 'bot', labelKey: 'links.filterBots' },
  { kind: 'agent', labelKey: 'links.filterAgents' }
]

const groups = computed(() =>
  KIND_ORDER.map(({ kind, labelKey }) => ({
    kind,
    labelKey,
    items: props.cards.filter((c) => c.kind === kind)
  })).filter((g) => g.items.length)
)

function isStaged(card: LinkSourceCard): boolean {
  return props.staged.some((s) => s.kind === card.kind && s.targetId === card.id)
}

const attached = computed(() => new Set(props.attachedKeys ?? []))
function isAttached(card: LinkSourceCard): boolean {
  return attached.value.has(`${card.kind}:${card.id}`)
}

function needsKey(card: LinkSourceCard): boolean {
  return card.status === 'needsKey'
}

function onCardClick(card: LinkSourceCard) {
  emit('toggle', { kind: card.kind, targetId: card.id, label: card.label })
}

const gridEl = ref<HTMLElement | null>(null)
// Non-spanning tiles, so the span grid's 3-column cap doesn't apply — see
// LinksWidgetPicker, which shares this row rhythm so the two read as one list.
const { columns } = useGridColumns(gridEl, { minCardPx: 78, gapPx: 6, max: 8 })
</script>

<template>
  <div ref="gridEl" class="flex flex-col gap-2">
    <div v-for="group in groups" :key="group.kind">
      <p class="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
        {{ t(group.labelKey) }}
        <span class="ml-1 font-medium opacity-70">{{ group.items.length }}</span>
      </p>
      <div class="grid gap-1.5" :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }">
        <button
          v-for="card in group.items"
          :key="`${card.kind}:${card.id}`"
          type="button"
          class="source-tile group relative flex aspect-square w-full min-w-0 flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border bg-elevated/40 px-1 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="isStaged(card) ? 'source-tile-on' : isAttached(card) ? 'source-tile-attached' : 'border-default'"
          :style="card.kind === 'agent' && card.accent ? { '--n-accent': card.accent } : {}"
          :aria-pressed="isStaged(card)"
          @click="onCardClick(card)"
        >
          <UIcon
            v-if="isStaged(card)"
            name="i-lucide-check-circle-2"
            class="absolute right-1 top-1 size-3 text-primary"
          />
          <UIcon
            v-else-if="isAttached(card)"
            name="i-lucide-link"
            class="absolute right-1 top-1 size-2.5 text-primary"
            :aria-label="t('links.alreadyAttached')"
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
            v-if="STATUS_KEY[card.status]"
            class="source-tag"
            :class="{ 'source-tag-warn': needsKey(card) }"
            role="button"
            tabindex="-1"
            @click.stop="needsKey(card) && openVenueConnector(card.id)"
          >
            {{ t(STATUS_KEY[card.status]!) }}
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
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
.source-tile-attached {
  border-color: color-mix(in oklch, var(--ui-primary) 35%, var(--ui-border));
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
