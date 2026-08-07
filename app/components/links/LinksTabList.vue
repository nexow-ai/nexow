<script setup lang="ts">
// The Links tab hub: say what you want in plain language, or browse everything this
// widget could be wired to and pick it yourself.
//
// The picker used to be split across two sub-tabs — "Widgets" and "Sources" — which
// meant half your inventory was always hidden behind a toggle you had to know to
// press, and a widget alone on its screen showed an empty grid with no hint that
// bots, agents and connections existed at all. They share one search box and one row
// of kind filters now; "All" really does show everything.
//
// Two genuinely different mechanisms still live behind that one picker:
//   - Widgets: an AI-generated glue Link (see LinksTabEditor).
//   - Sources (Connections/Bots/Agents): a lightweight WidgetAttachment (no glue
//     code) that only exists after an AI rebuild teaches this widget's OWN code to
//     use it (see LinksRebuildBar). Staged, not automatic.
// The natural-language composer picks between them for you (see LinksNlComposer);
// the picker still lets you choose directly.
import { computed, onMounted, ref } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { useLinkInventory } from '~/composables/links/useLinkInventory'
import { useWidgetAttachments } from '~/composables/links/useWidgetAttachments'
import type { LinkPlanAttach, LinkPlanLink } from '~/codegen/linkPlanContract'
import type { Link } from '~/widgets/db/linkDb'
import type { AttachmentKind, StagedAttachment } from '~/widgets/db/attachmentDb'
import type { LinksRadialNode } from './radialTypes'

const props = defineProps<{ widgetId: string, widgetTitle: string }>()
const emit = defineEmits<{
  edit: [id: string]
  /** A link was created from a sentence — open it and generate straight away. */
  autoGenerate: [id: string, prompt: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const links = useLinks()
const attachmentsStore = useWidgetAttachments()
const inventory = useLinkInventory(() => props.widgetId)
const { titleFor } = inventory

onMounted(() => {
  void inventory.load()
})

type KindFilter = 'all' | 'widget' | AttachmentKind

const FILTERS: { key: KindFilter, labelKey: string }[] = [
  { key: 'all', labelKey: 'links.filterAll' },
  { key: 'widget', labelKey: 'links.filterWidgets' },
  { key: 'connection', labelKey: 'links.filterConnections' },
  { key: 'bot', labelKey: 'links.filterBots' },
  { key: 'agent', labelKey: 'links.filterAgents' }
]

const query = ref('')
const filter = ref<KindFilter>('all')
const staged = ref<StagedAttachment[]>([])
/** Seeded by an 'attach' plan so the rebuild bar opens with the AI's instruction. */
const rebuildInstruction = ref('')

const needle = computed(() => query.value.trim().toLowerCase())
const showWidgets = computed(() => filter.value === 'all' || filter.value === 'widget')

const widgetMatches = computed(() => {
  if (!showWidgets.value) return []
  const q = needle.value
  return q ? inventory.widgets.value.filter((w) => w.title.toLowerCase().includes(q)) : inventory.widgets.value
})

const sourceMatches = computed(() => {
  const q = needle.value
  return inventory.sources.value.filter((c) => {
    if (filter.value !== 'all' && c.kind !== filter.value) return false
    return !q || c.label.toLowerCase().includes(q)
  })
})

const hasAnything = computed(() => inventory.widgets.value.length > 0 || inventory.sources.value.length > 0)
const hasMatches = computed(() => widgetMatches.value.length > 0 || sourceMatches.value.length > 0)

/** Filtered to a kind you own none of, with an empty search box: "no matches" would
 *  blame the query, when the real answer is that there are no bots (or agents, or
 *  widgets) to wire to yet. Each kind says so in its own words, and points somewhere. */
const EMPTY_KIND_KEY: Partial<Record<KindFilter, string>> = {
  widget: 'links.noWidgetsToLink',
  bot: 'links.noBotsYet',
  agent: 'links.noAgentsYet'
}
const emptyKindKey = computed(() => {
  if (needle.value || filter.value === 'all') return null
  const kind = filter.value
  const empty = kind === 'widget'
    ? inventory.widgets.value.length === 0
    : inventory.sources.value.every((c) => c.kind !== kind)
  return empty ? (EMPTY_KIND_KEY[kind] ?? null) : null
})

const myLinks = computed(() =>
  links.links.value.filter((l) => l.sourceWidgetId === props.widgetId || l.targetWidgetId === props.widgetId)
)
const myAttachments = computed(() => attachmentsStore.attachments.value.filter((a) => a.widgetId === props.widgetId))

function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleFor(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

const KIND_ICON: Record<AttachmentKind, string> = {
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit'
}

async function removeLink(id: string) {
  await links.remove(id)
}
async function removeAttachment(id: string) {
  await attachmentsStore.remove(id)
}

// --- Widget picker -> hand off to the existing create-or-open flow in LinksTab.vue.
async function onPickWidget(targetId: string) {
  const link = await links.create({ sourceWidgetId: props.widgetId, targetWidgetId: targetId })
  emit('edit', link.id)
}

// --- Source picker -> stage/unstage (the actual rebuild lives in LinksRebuildBar).
function onToggleSource(payload: StagedAttachment) {
  const i = staged.value.findIndex((s) => s.kind === payload.kind && s.targetId === payload.targetId)
  if (i >= 0) staged.value = staged.value.filter((_, idx) => idx !== i)
  else staged.value = [...staged.value, payload]
}
function onRemoveStaged(index: number) {
  staged.value = staged.value.filter((_, i) => i !== index)
}
function onRebuilt() {
  staged.value = []
  rebuildInstruction.value = ''
}

// --- Natural language. A resolved plan is applied, not just displayed: a 'link'
// plan creates the link and asks the host to generate its code immediately (the
// editor shows the stream and owns the Stop button), while an 'attach' plan stages
// its sources with the instruction pre-filled — that one still costs a widget
// rebuild, so it waits for a deliberate click.
async function onPlannedLink(plan: LinkPlanLink) {
  const link = await links.create({
    sourceWidgetId: props.widgetId,
    targetWidgetId: plan.targetWidgetId,
    bidirectional: plan.bidirectional,
    title: plan.title
  })
  emit('autoGenerate', link.id, plan.instruction)
}

function onPlannedAttach(plan: LinkPlanAttach) {
  const resolved = plan.sources
    .map((s) => inventory.sourceFor(s.kind, s.id))
    .filter((card): card is NonNullable<typeof card> => !!card)
    .map((card) => ({ kind: card.kind, targetId: card.id, label: card.label }))
  if (!resolved.length) return
  staged.value = resolved
  rebuildInstruction.value = plan.instruction
  // Reveal what was picked: an "all" list scrolled elsewhere would hide the change.
  filter.value = resolved[0]!.kind
  query.value = ''
}

// --- The live map: enabled links + attachments, as radial nodes.
const radialNodes = computed<LinksRadialNode[]>(() => [
  ...myLinks.value.filter((l) => l.enabled).map((l) => ({ id: l.id, kind: 'widget' as const, label: other(l).title })),
  ...myAttachments.value.filter((a) => a.enabled).map((a) => ({ id: a.id, kind: a.kind, label: a.label }))
])

const hasWiring = computed(() => myLinks.value.length > 0 || myAttachments.value.length > 0)
</script>

<template>
  <!-- One scroll surface for the whole tab. Splitting it into a fixed header plus a
       flex-1 picker looks tidier but collapses in a real inspector: the radial art,
       composer, blurb, search and chips are all fixed-height, so on a ~700px panel the
       picker was the only thing that could shrink — and it shrank to nothing. Scrolling
       the lot instead, with the search and filters pinned, keeps the picker reachable at
       any panel height. -->
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="min-h-0 flex-1 overflow-y-auto pr-0.5">
      <LinksRadialArt :nodes="radialNodes" />

      <LinksNlComposer
        class="mt-3"
        :widget-id="widgetId"
        :widget-title="widgetTitle"
        @link="onPlannedLink"
        @attach="onPlannedAttach"
      />

      <p class="mt-3 text-center text-[11px] leading-snug text-muted">
        {{ t('links.explainAll') }}
      </p>

      <div class="sticky top-0 z-10 mt-3 flex flex-col gap-1.5 bg-default pb-1.5">
        <UInput
          v-model="query"
          size="xs"
          icon="i-lucide-search"
          :placeholder="t('links.searchEverything')"
        />

        <div class="flex flex-wrap gap-1">
          <button
            v-for="f in FILTERS"
            :key="f.key"
            type="button"
            class="filter-chip"
            :class="{ 'filter-chip-on': filter === f.key }"
            @click="filter = f.key"
          >
            {{ t(f.labelKey) }}
          </button>
        </div>
      </div>

      <p v-if="!hasAnything" class="px-1 py-4 text-center text-[11px] leading-snug text-dimmed">
        {{ t('links.nothingToWire') }}
      </p>
      <p v-else-if="emptyKindKey" class="px-1 py-4 text-center text-[11px] leading-snug text-dimmed">
        {{ t(emptyKindKey) }}
      </p>
      <p v-else-if="!hasMatches" class="px-1 py-3 text-center text-[11px] text-dimmed">
        {{ t('links.noMatches') }}
      </p>
      <div v-else class="flex flex-col gap-2">
        <LinksWidgetPicker v-if="widgetMatches.length" :entries="widgetMatches" @pick="onPickWidget" />
        <LinksSourcePicker v-if="sourceMatches.length" :cards="sourceMatches" :staged="staged" @toggle="onToggleSource" />
      </div>

      <!-- My wiring -->
      <div class="mt-3 border-t border-default pt-2">
        <p class="mb-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('links.myWiring') }}
        </p>
        <div
          v-if="!hasWiring"
          class="links-empty flex flex-col items-center gap-2.5 px-1 py-4 text-center"
          role="status"
        >
          <LinksEmptyArt />
          <div class="flex max-w-[15rem] flex-col items-center gap-1">
            <p class="text-[13px] font-semibold tracking-tight text-highlighted">
              {{ t('links.emptyTitle') }}
            </p>
            <p class="text-[11px] leading-snug text-muted">
              {{ t('links.emptyBody') }}
            </p>
          </div>
        </div>
        <div v-else class="flex flex-col gap-1">
          <div
            v-for="l in myLinks"
            :key="l.id"
            class="flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
            :class="l.enabled ? '' : 'opacity-60'"
          >
            <button class="flex min-w-0 flex-1 items-center gap-1.5 text-left" @click="emit('edit', l.id)">
              <UIcon name="i-lucide-link" class="size-3.5 shrink-0 text-dimmed" />
              <span class="truncate text-xs text-highlighted">{{ l.title }}</span>
              <span class="shrink-0 text-[11px] text-dimmed">{{ arrow(l) }} {{ other(l).title }}</span>
            </button>
            <USwitch
              :model-value="l.enabled"
              size="xs"
              :aria-label="l.enabled ? t('links.disableLink') : t('links.enableLink')"
              @update:model-value="links.toggle(l.id, $event)"
            />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('links.deleteLink')"
              @click="removeLink(l.id)"
            />
          </div>

          <div
            v-for="a in myAttachments"
            :key="a.id"
            class="flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
            :class="a.enabled ? '' : 'opacity-60'"
          >
            <span class="flex min-w-0 flex-1 items-center gap-1.5">
              <UIcon :name="KIND_ICON[a.kind]" class="size-3.5 shrink-0 text-dimmed" />
              <span class="truncate text-xs text-highlighted">{{ a.label }}</span>
            </span>
            <USwitch
              :model-value="a.enabled"
              size="xs"
              :aria-label="a.enabled ? t('links.disableAttachment') : t('links.enableAttachment')"
              @update:model-value="attachmentsStore.setEnabled(a.id, $event)"
            />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('links.removeAttachment')"
              @click="removeAttachment(a.id)"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Stays pinned below the scroller: it's the confirm step for what you just
         staged, and it can't be the one thing that scrolls out of reach. -->
    <LinksRebuildBar
      v-if="staged.length"
      class="mt-2 shrink-0"
      :widget-id="widgetId"
      :staged="staged"
      :instruction="rebuildInstruction"
      @remove="onRemoveStaged"
      @rebuilt="onRebuilt"
    />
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

.links-empty {
  animation: links-empty-in 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes links-empty-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .links-empty {
    animation: none;
  }
}
</style>
