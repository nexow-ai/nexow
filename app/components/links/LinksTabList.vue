<script setup lang="ts">
// The Links tab hub: say what you want in plain language, see what this widget is
// already wired to, or browse everything it could be wired to and pick it yourself.
//
// The picker used to be split across two sub-tabs — "Widgets" and "Sources" — which
// meant half your inventory was always hidden behind a toggle you had to know to
// press, and a widget alone on its screen showed an empty grid with no hint that
// bots, agents and connections existed at all. They share one search box and one row
// of kind filters now; "All" really does show everything.
//
// Order matters here: "My wiring" sits ABOVE the browse surface. It used to be last,
// under a picker grid that can run to dozens of tiles, so the one list you come back
// to manage (disable this, remove that) was the one thing you had to scroll past
// everything else to reach — while the picker, which you only need when adding
// something new, greeted you every time.
//
// Two genuinely different mechanisms still live behind that one picker:
//   - Widgets: an AI-generated glue Link (see LinksTabEditor).
//   - Sources (Connections/Bots/Agents): a lightweight WidgetAttachment (no glue
//     code) that only exists after an AI rebuild teaches this widget's OWN code to
//     use it (see LinksRebuildBar). Staged, not automatic.
// The natural-language composer picks between them for you (see LinksNlComposer);
// the picker still lets you choose directly, and marks what is already wired so a
// second pick reads as "you have this" rather than silently repeating the first.
import { computed, onMounted, ref } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { useLinkInventory } from '~/composables/links/useLinkInventory'
import { useWidgetAttachments } from '~/composables/links/useWidgetAttachments'
import type { LinkPlanAttach, LinkPlanLink } from '~/codegen/linkPlanContract'
import type { Link } from '~/widgets/db/linkDb'
import type { AttachmentKind, StagedAttachment, WidgetAttachment } from '~/widgets/db/attachmentDb'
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

/** Gates the "this bot no longer exists" verdict below: before the bots/agents stores
 *  have answered, EVERY attachment looks dangling. */
const inventoryReady = ref(false)

onMounted(async () => {
  // The attachments store is a useState singleton that nothing else populates — without
  // this load() every attachment (and the radial map's picture of them) silently
  // disappeared on a reload while the rows sat safely in the database.
  await Promise.all([attachmentsStore.load(), inventory.load()])
  inventoryReady.value = true
  void healLabels()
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

const KIND_ICON: Record<AttachmentKind, string> = {
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit'
}

interface AttachmentRow {
  row: WidgetAttachment
  label: string
  icon: string
  accent?: string
  /** Its bot/agent has been deleted since — the widget's rebuilt code now listens to
   *  something that will never emit, which is worth saying out loud. */
  missing: boolean
}

/** Attachment rows resolved against the LIVE inventory. The stored `label` is a
 *  snapshot taken at attach time (so a deleted target still renders something), which
 *  also means a renamed bot kept showing its old name here forever. */
const myAttachments = computed<AttachmentRow[]>(() =>
  attachmentsStore.attachments.value
    .filter((a) => a.widgetId === props.widgetId)
    .map((a) => {
      const card = inventory.sourceFor(a.kind, a.targetId)
      return {
        row: a,
        label: card?.label ?? a.label,
        icon: card?.icon ?? KIND_ICON[a.kind],
        accent: card?.accent,
        // Connections come from the static catalog, so one is never truly "gone" —
        // only an owned bot or agent can be deleted out from under an attachment.
        missing: inventoryReady.value && !card && a.kind !== 'connection'
      }
    })
)

/** Write the live names back onto the stored rows, so the snapshot self-heals rather
 *  than drifting further every time a bot is renamed. */
async function healLabels() {
  for (const entry of myAttachments.value) {
    if (!entry.missing && entry.label !== entry.row.label) {
      await attachmentsStore.refreshLabel(entry.row.id, entry.label)
    }
  }
}

function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleFor(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

/** What the pickers below grey out as "you already have this". Links are upserted on
 *  the widget PAIR and attachments on (kind, target), so a second pick reopens or
 *  refreshes the first rather than adding a duplicate — the badge is what makes that
 *  predictable instead of surprising. */
const linkedWidgetIds = computed(() => myLinks.value.map((l) => other(l).id))
const attachedKeys = computed(() => myAttachments.value.map((a) => `${a.row.kind}:${a.row.targetId}`))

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
  ...myAttachments.value
    .filter((a) => a.row.enabled)
    .map((a) => ({ id: a.row.id, kind: a.row.kind, label: a.label, accent: a.accent }))
])

const wiringCount = computed(() => myLinks.value.length + myAttachments.value.length)
const hasWiring = computed(() => wiringCount.value > 0)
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
      <p class="mt-1 text-center text-[11px] font-medium text-muted">
        {{ hasWiring ? t('links.wiredCount', { count: wiringCount }) : t('links.nothingWiredYet') }}
      </p>

      <LinksNlComposer
        class="mt-2.5"
        :widget-id="widgetId"
        :widget-title="widgetTitle"
        @link="onPlannedLink"
        @attach="onPlannedAttach"
      />

      <!-- My wiring — first, because managing what exists beats browsing what doesn't. -->
      <section class="mt-3">
        <p class="mb-1.5 flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('links.myWiring') }}
          <span v-if="hasWiring" class="rounded-full bg-elevated px-1.5 py-px text-[9.5px] font-medium normal-case tracking-normal">
            {{ wiringCount }}
          </span>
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
            class="wiring-row flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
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
            :key="a.row.id"
            class="wiring-row flex items-center gap-2 rounded-md border px-2 py-1.5"
            :class="[a.row.enabled ? '' : 'opacity-60', a.missing ? 'border-warning/40' : 'border-default']"
          >
            <span class="flex min-w-0 flex-1 items-center gap-1.5">
              <UIcon
                :name="a.icon"
                class="size-3.5 shrink-0"
                :class="a.missing ? 'text-warning' : 'text-dimmed'"
                :style="a.accent && !a.missing ? { color: a.accent } : undefined"
              />
              <span class="truncate text-xs text-highlighted">{{ a.label }}</span>
              <span v-if="a.missing" class="shrink-0 text-[10px] font-medium text-warning">
                {{ t('links.attachmentMissing') }}
              </span>
            </span>
            <USwitch
              :model-value="a.row.enabled"
              size="xs"
              :aria-label="a.row.enabled ? t('links.disableAttachment') : t('links.enableAttachment')"
              @update:model-value="attachmentsStore.setEnabled(a.row.id, $event)"
            />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('links.removeAttachment')"
              @click="removeAttachment(a.row.id)"
            />
          </div>
        </div>
      </section>

      <!-- Add wiring — the full inventory, one search box, one row of kind filters. -->
      <section class="mt-3 border-t border-default pt-2">
        <div class="sticky top-0 z-10 flex flex-col gap-1.5 bg-default pb-1.5">
          <p class="flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('links.addWiring') }}
          </p>
          <UInput
            v-model="query"
            size="xs"
            type="search"
            icon="i-lucide-search"
            :aria-label="t('links.searchEverything')"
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

        <p class="px-0.5 pb-1.5 text-[10.5px] leading-snug text-dimmed">
          {{ t('links.explainAll') }}
        </p>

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
          <LinksWidgetPicker
            v-if="widgetMatches.length"
            :entries="widgetMatches"
            :linked-ids="linkedWidgetIds"
            @pick="onPickWidget"
          />
          <LinksSourcePicker
            v-if="sourceMatches.length"
            :cards="sourceMatches"
            :staged="staged"
            :attached-keys="attachedKeys"
            @toggle="onToggleSource"
          />
        </div>
      </section>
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

.wiring-row {
  transition: background 0.12s, border-color 0.12s;
}
.wiring-row:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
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
