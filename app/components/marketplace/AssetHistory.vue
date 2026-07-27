<script setup lang="ts">
// The lineage of a marketplace asset — its "git log".
//
// Every publication in the chain, oldest first: who published it, when, and what it
// descends from. An author's own follow-up version continues their line; somebody
// else's remake BRANCHES, and is drawn indented off its parent with the remaker's
// name. Retracted (unlisted) versions stay in the list greyed out — removing them
// would break the chain that credits the people underneath.
//
// The list carries no code: this is provenance, not a download.
import type { AssetHistoryNode, AssetKind } from '~/marketplace/assetTypes'

const props = defineProps<{
  open: boolean
  /** Any version of the lineage — the RPC resolves it to the whole root. */
  assetId: string | null
  kind: AssetKind
  /** Highlighted as "this one" (the card the viewer opened history from). */
  currentAssetId?: string | null
}>()

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { t } = useI18n({ useScope: 'global' })
const { history } = useMarketplaceAssets()

const nodes = ref<AssetHistoryNode[]>([])
const loading = ref(false)

watch(
  () => [props.open, props.assetId] as const,
  async ([open, id]) => {
    if (!open || !id) return
    loading.value = true
    try {
      nodes.value = await history(id)
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)

/** Author of each version, by id — so a branch can name what it forked from. */
const byId = computed(() => new Map(nodes.value.map((n) => [n.assetId, n])))

function authorOf(node: AssetHistoryNode): string {
  return node.authorDisplayName || node.authorUsername || t('community.post.unnamed')
}

/** A remake is a version whose parent was published by someone else. */
function isBranch(node: AssetHistoryNode): boolean {
  const parent = node.parentId ? byId.value.get(node.parentId) : null
  return !!parent && parent.authorId !== node.authorId
}

function parentLabel(node: AssetHistoryNode): string {
  const parent = node.parentId ? byId.value.get(node.parentId) : null
  if (!parent) return ''
  return t('marketplace.history.forkedFrom', {
    version: parent.version,
    name: parent.authorUsername || t('community.post.unnamed')
  })
}

function when(value: string): string {
  const then = new Date(value).getTime()
  if (!Number.isFinite(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('marketplace.history.justNow')
  const mins = Math.round(secs / 60)
  if (mins < 60) return t('marketplace.history.minutesAgo', { n: mins })
  const hours = Math.round(mins / 60)
  if (hours < 24) return t('marketplace.history.hoursAgo', { n: hours })
  const days = Math.round(hours / 24)
  if (days < 30) return t('marketplace.history.daysAgo', { n: days })
  return new Date(then).toLocaleDateString()
}

const originAuthor = computed(() => (nodes.value.length ? nodes.value[0] : null))
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('marketplace.history.title')"
    :description="originAuthor
      ? t('marketplace.history.subtitle', {
        name: originAuthor.authorUsername || t('community.post.unnamed'),
        count: nodes.length
      })
      : ''"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div v-if="loading" class="flex justify-center py-8">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>

      <div v-else-if="!nodes.length" class="flex flex-col items-center gap-2 py-8 text-center">
        <UIcon name="i-lucide-git-commit-horizontal" class="size-7 text-dimmed" />
        <p class="text-sm text-muted">{{ t('marketplace.history.empty') }}</p>
      </div>

      <ol v-else class="relative flex flex-col gap-0">
        <li
          v-for="node in nodes"
          :key="node.assetId"
          class="relative flex gap-3 pb-4 last:pb-0"
          :class="isBranch(node) ? 'ps-6' : ''"
        >
          <!-- Rail: the vertical line joining consecutive publications. -->
          <span
            aria-hidden="true"
            class="absolute bottom-0 top-6 w-px bg-accented"
            :class="isBranch(node) ? 'start-[2.4rem]' : 'start-[0.9rem]'"
          />
          <div class="relative z-10 shrink-0">
            <UAvatar
              :src="node.authorAvatarUrl ?? undefined"
              :alt="authorOf(node)"
              size="sm"
              :class="node.assetId === props.currentAssetId ? 'ring-2 ring-primary' : ''"
            />
          </div>

          <div class="min-w-0 flex-1" :class="node.unlisted ? 'opacity-50' : ''">
            <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span class="text-sm font-medium text-highlighted">{{ authorOf(node) }}</span>
              <span class="rounded-full bg-elevated px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted">
                v{{ node.version }}
              </span>
              <span
                v-if="!node.parentId"
                class="rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary"
              >{{ t('marketplace.history.original') }}</span>
              <span
                v-else-if="isBranch(node)"
                class="rounded-full bg-elevated px-1.5 py-px text-[10px] font-medium text-muted"
              >{{ t('marketplace.history.remake') }}</span>
              <span
                v-if="node.assetId === props.currentAssetId"
                class="rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary"
              >{{ t('marketplace.history.thisOne') }}</span>
              <span v-if="node.unlisted" class="text-[10px] text-dimmed">{{ t('marketplace.history.unlisted') }}</span>
            </div>

            <p class="truncate text-[13px] text-muted">{{ node.title }}</p>
            <p class="text-[11px] text-dimmed">
              <span>{{ when(node.publishedAt) }}</span>
              <template v-if="node.parentId"> · {{ parentLabel(node) }}</template>
              <template v-if="node.installCount">
                · {{ t('community.artifact.installs', { n: node.installCount }) }}
              </template>
            </p>
          </div>
        </li>
      </ol>
    </template>
  </UiModal>
</template>
