<script setup lang="ts">
// A WIDGET'S PUBLIC LIFE: every version its lineage has published, and everything
// anyone forked off it.
//
// The version rail answers this inside the builder, for the copy you hold. This
// answers it for the copy everyone else can see — which is a different question, and
// until `lineage_id` became a column (0099) it was not answerable at all: the lineage
// lived inside the payload jsonb, where nothing could index or join it.
//
// Two relations, drawn as one list because they are one story told in order:
//
//   version   the same lineage, published again — the author iterating
//   fork      someone else's lineage that descended from it — the widget spreading
//
// A fork is the interesting row. It is the evidence that a widget was worth building
// on, and it names the person who did it.
import type { Database } from '~/types/database.types'

const props = defineProps<{
  lineageId: string | null
  /** The listing this sheet was opened from — marked, not linked. */
  currentAssetId?: string | null
}>()

const emit = defineEmits<{ open: [assetId: string] }>()

const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()

type Row = Database['public']['Functions']['widget_lineage']['Returns'][number]

const rows = ref<Row[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  if (!props.lineageId) {
    rows.value = []
    return
  }
  loading.value = true
  try {
    const { data } = await supabase.rpc('widget_lineage', { p_lineage_id: props.lineageId })
    rows.value = data ?? []
  } catch {
    rows.value = []
  } finally {
    loading.value = false
  }
}

// Loaded on OPEN rather than on mount: the sheet is closed almost always, and a
// listing page should not pay for a query nobody asked for.
watch([open, () => props.lineageId], ([isOpen]) => { if (isOpen) void load() })

const versions = computed(() => rows.value.filter((r) => r.relation === 'version'))
const forks = computed(() => rows.value.filter((r) => r.relation === 'fork'))

function when(value: string): string {
  return new Date(value).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })
}
</script>

<template>
  <UModal v-model:open="open" :title="t('marketplace.lineage.title')">
    <template #body>
      <div class="flex flex-col gap-3">
        <p class="text-[11.5px] leading-relaxed text-muted">{{ t('marketplace.lineage.blurb') }}</p>

        <div v-if="loading" class="py-4 text-center text-xs text-dimmed">
          {{ t('marketplace.lineage.loading') }}
        </div>

        <template v-else>
          <section v-if="versions.length">
            <h3 class="lineage-heading">{{ t('marketplace.lineage.versions', { n: versions.length }) }}</h3>
            <ul class="lineage-list">
              <li v-for="row in versions" :key="row.asset_id">
                <button
                  type="button"
                  class="lineage-row"
                  :class="{ 'lineage-row--current': row.asset_id === currentAssetId }"
                  @click="emit('open', row.asset_id); open = false"
                >
                  <span class="lineage-version">v{{ row.version }}</span>
                  <span class="lineage-title">{{ row.title }}</span>
                  <CommunityAuthorChip
                    dense
                    :author-id="row.author_id ?? undefined"
                    :author-username="row.author_username"
                  />
                  <span class="lineage-meta">{{ when(row.published_at) }}</span>
                </button>
              </li>
            </ul>
          </section>

          <!-- The forks. Someone else's lineage, descended from this one. -->
          <section v-if="forks.length">
            <h3 class="lineage-heading">
              <UIcon name="i-lucide-git-fork" class="size-3 text-primary/70" />
              {{ t('marketplace.lineage.forks', { n: forks.length }) }}
            </h3>
            <ul class="lineage-list">
              <li v-for="row in forks" :key="row.asset_id">
                <button type="button" class="lineage-row" @click="emit('open', row.asset_id); open = false">
                  <UIcon name="i-lucide-git-branch" class="size-3 shrink-0 text-primary/70" />
                  <span class="lineage-title">{{ row.title }}</span>
                  <CommunityAuthorChip
                    dense
                    :author-id="row.author_id ?? undefined"
                    :author-username="row.author_username"
                  />
                  <span class="lineage-meta">{{ when(row.published_at) }}</span>
                </button>
              </li>
            </ul>
          </section>

          <p v-if="!rows.length" class="py-3 text-center text-xs text-dimmed">
            {{ t('marketplace.lineage.empty') }}
          </p>
        </template>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.lineage-heading {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  margin-bottom: 0.35rem;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
}

.lineage-list {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.lineage-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.5rem;
  border-radius: 0.5rem;
  padding: 0.35rem 0.5rem;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s;
}

.lineage-row:hover {
  background: var(--ui-bg-elevated);
}

/* Where you already are. Marked rather than hidden: the list is a map, and a map
   that omits your own position is harder to read, not simpler. */
.lineage-row--current {
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent);
}

.lineage-version {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--ui-primary);
}

.lineage-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 550;
  color: var(--ui-text-highlighted);
}

.lineage-meta {
  flex-shrink: 0;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
}
</style>
