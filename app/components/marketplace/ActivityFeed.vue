<script setup lang="ts">
// The marketplace, in motion: publications, installs and forks as they happen.
//
// The same component serves three scopes because they are the same stream filtered
// three ways — global (Discover), one person (their profile), one widget (its lineage
// page). A separate implementation per surface would drift on ordering, on how a fork
// is phrased, and on what happens when the list is empty.
//
// Rows are authored, so every one of them is a way to reach a person: the actor and
// the origin author are both CommunityAuthorChips, not text.
import { useMarketplaceActivity, type ActivityEvent } from '~/composables/marketplace/useMarketplaceActivity'
import { ASSET_ICONS, type AssetKind } from '~/marketplace/assetTypes'

const props = withDefaults(defineProps<{
  /** One person's activity (their profile). */
  actorId?: string
  /** One widget's activity (its lineage page). */
  lineageId?: string
  limit?: number
  /** Compact rows for a side panel. */
  dense?: boolean
  /** Only events about this kind of asset — the Marketplace panel shelves widgets
   *  alone, so its live strip should not announce a theme nobody can browse. */
  assetKind?: AssetKind
}>(), { actorId: undefined, lineageId: undefined, limit: 30, dense: false, assetKind: undefined })

const emit = defineEmits<{ open: [assetId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { events: allEvents, loading, load, start } = useMarketplaceActivity(() => ({
  ...(props.actorId ? { actorId: props.actorId } : {}),
  ...(props.lineageId ? { lineageId: props.lineageId } : {}),
  limit: props.limit
}))

const events = computed(() =>
  props.assetKind ? allEvents.value.filter((e) => e.assetKind === props.assetKind) : allEvents.value
)

onMounted(() => {
  void load()
  start()
})

// A scope change is a different question, so it reloads rather than filtering what is
// already on screen.
watch(() => [props.actorId, props.lineageId], () => { void load() })

const { relativeTime } = useRelativeTime(() => t('community.time.now'))

function icon(event: ActivityEvent): string {
  if (event.kind === 'forked') return 'i-lucide-git-branch'
  if (event.kind === 'installed') return 'i-lucide-download'
  return 'i-lucide-sparkles'
}

/** What happened, phrased for the row. Deliberately just the verb: the asset kind is
 *  already carried by the icon on the title beneath, and `marketplace.kinds.*` are
 *  plural tab labels ("Widgets") that read as nonsense inside a sentence. A fork names
 *  both sides — that is the whole point of recording it as a fork. */
function verb(event: ActivityEvent): string {
  if (event.kind === 'forked') return t('marketplace.activity.forked')
  if (event.kind === 'installed') return t('marketplace.activity.installed')
  return t('marketplace.activity.published')
}

function assetIcon(event: ActivityEvent): string {
  return ASSET_ICONS[event.assetKind as AssetKind] ?? ASSET_ICONS.widget
}
</script>

<template>
  <div class="activity-feed" :class="{ 'activity-feed--dense': dense }">
    <UiLoadingSkeleton v-if="loading && !events.length" :rows="4" class="py-2" />
    <p v-else-if="!events.length" class="activity-empty">
      {{ t('marketplace.activity.empty') }}
    </p>

    <TransitionGroup name="activity-row" tag="ol" class="activity-list">
      <li v-for="event in events" :key="event.id" class="activity-row">
        <UIcon :name="icon(event)" class="activity-icon size-3.5" />

        <div class="activity-body">
          <div class="activity-line">
            <CommunityAuthorChip
              dense
              :author-id="event.actorId ?? undefined"
              :author-username="event.actorUsername || null"
            />
            <span class="activity-verb">{{ verb(event) }}</span>
            <!-- A fork is the one event with two people in it. -->
            <template v-if="event.kind === 'forked' && event.originUsername">
              <span class="activity-verb">{{ t('marketplace.activity.from') }}</span>
              <CommunityAuthorChip dense :author-username="event.originUsername" />
            </template>
          </div>

          <button
            v-if="event.assetId"
            type="button"
            class="activity-title"
            @click="emit('open', event.assetId)"
          >
            <UIcon :name="assetIcon(event)" class="size-3 shrink-0 opacity-70" />
            <span class="truncate">{{ event.title || t('marketplace.activity.untitled') }}</span>
          </button>
          <span v-else class="activity-title activity-title--gone">
            {{ event.title || t('marketplace.activity.untitled') }}
          </span>
        </div>

        <time class="activity-time" :datetime="event.createdAt">{{ relativeTime(event.createdAt) }}</time>
      </li>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.activity-feed {
  display: flex;
  min-height: 0;
  flex-direction: column;
}

.activity-list {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.activity-row {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  border-radius: 0.5rem;
  padding: 0.4rem 0.5rem;
  transition: background 0.15s;
}

.activity-row:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
}

.activity-icon {
  margin-top: 0.15rem;
  flex-shrink: 0;
  color: var(--ui-primary);
  opacity: 0.8;
}

.activity-body {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 0.15rem;
}

.activity-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
}

.activity-verb {
  font-size: 11px;
  color: var(--ui-text-muted);
}

.activity-title {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.3rem;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  text-align: left;
}

.activity-title:hover {
  color: var(--ui-primary);
}

/* The listing was withdrawn. The event still happened, so the row stays — a feed that
   erased its own history whenever a seller delisted would be a worse record than none. */
.activity-title--gone {
  cursor: default;
  color: var(--ui-text-dimmed);
}

.activity-title--gone:hover {
  color: var(--ui-text-dimmed);
}

.activity-time {
  flex-shrink: 0;
  padding-top: 0.15rem;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
}

.activity-empty {
  padding: 0.75rem 0.5rem;
  font-size: 11.5px;
  color: var(--ui-text-dimmed);
}

.activity-feed--dense .activity-row {
  padding: 0.3rem 0.4rem;
}

/* New events arrive at the top; they slide in rather than appearing, so a feed you
   are reading tells you it moved. */
.activity-row-enter-active,
.activity-row-move {
  transition: transform 0.32s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.32s ease;
}

.activity-row-enter-from {
  opacity: 0;
  transform: translateY(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .activity-row-enter-active,
  .activity-row-move {
    transition: none;
  }
}
</style>
