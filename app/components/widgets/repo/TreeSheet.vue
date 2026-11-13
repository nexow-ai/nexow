<script setup lang="ts">
// The whole tree of a widget, like a repository's network graph: the original's history, every
// fork beside the version it split from, every commit with its number, author, time and
// picture. Any version can be installed from here ("use this version") — its first change then
// forks it from exactly that version — and the path back to the original first version is
// always drawn, however deep the fork being looked at.
import { useRepoTree } from '~/composables/widgets/useRepoTree'
import { useRepoInstall } from '~/composables/widgets/useRepoInstall'
import { useVersionPictures } from '~/composables/widgets/useVersionPictures'
import { shortCommitId } from '~/widgets/commitId'
import type { GraphRow } from '~/widgets/repo/graph'
import type { RepoVisibility, WidgetRepo, WidgetRepoLink } from '~/widgets/repo/types'
import type { WidgetArtifact } from '~/types/profileFeed'
import { checkout } from '~/widgets/repo/client'

const props = defineProps<{
  lineageId: string | null
  /** The commit the reader is running, marked "you are here". */
  currentCommitId?: string | null
  /** The local widget the tree was opened from: when this account owns its repo, the
   *  sheet offers the owner's controls (publish a fork, stop sharing code, live sync). */
  widgetId?: string | null
}>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const toast = useToast()
const repoTree = useRepoTree(() => props.lineageId)
const { installCommit } = useRepoInstall()
const versionPictures = useVersionPictures()

watch([open, () => props.lineageId], ([isOpen]) => {
  if (!isOpen) return
  void repoTree.load()
  void loadOwned()
}, { immediate: true })

// ---- the owner's controls -----------------------------------------------------------------
const owned = ref<WidgetRepoLink | null>(null)
const ownerBusy = ref(false)
async function loadOwned(): Promise<void> {
  owned.value = null
  if (!props.widgetId) return
  const { ownedRepoLink } = await import('~/widgets/repo/sync')
  owned.value = await ownedRepoLink(props.widgetId).catch(() => null)
}
const ownedRepo = computed(() => repoTree.repos.value.find((r) => r.lineageId === owned.value?.lineageId) ?? null)
const isFork = computed(() => !!ownedRepo.value?.forkedFromLineageId)
/** A fork publishes the way what it forked is shared, by default. */
const suggested = computed<'source' | 'public'>(() => owned.value?.upstream?.visibility === 'public' ? 'public' : 'source')

async function openCode(visibility: 'source' | 'public'): Promise<void> {
  if (!props.widgetId || ownerBusy.value) return
  ownerBusy.value = true
  try {
    const { openWidgetRepo } = await import('~/widgets/repo/sync')
    const next = await openWidgetRepo(props.widgetId, visibility)
    if (!next) throw new Error('not opened')
    owned.value = next
    toast.add({ title: t('widget.repoTree.owner.published'), color: 'success', icon: 'i-lucide-check' })
    await repoTree.load()
  } catch {
    toast.add({ title: t('widget.repoTree.owner.failed'), color: 'error', icon: 'i-lucide-triangle-alert' })
  } finally {
    ownerBusy.value = false
  }
}

async function updateOwned(patch: { sync?: boolean; visibility?: RepoVisibility }): Promise<void> {
  if (!props.widgetId || ownerBusy.value) return
  ownerBusy.value = true
  try {
    const { updateWidgetRepo } = await import('~/widgets/repo/sync')
    const next = await updateWidgetRepo(props.widgetId, patch)
    if (!next) throw new Error('not updated')
    owned.value = next
    await repoTree.load()
  } catch {
    toast.add({ title: t('widget.repoTree.owner.failed'), color: 'error', icon: 'i-lucide-triangle-alert' })
  } finally {
    ownerBusy.value = false
  }
}

const LANE_W = 16
const ROW_H = 56
const DOT = 5

const layout = computed(() => repoTree.layout.value)
const lanes = computed(() => layout.value.lanes)
const gutter = computed(() => Math.max(1, lanes.value.length) * LANE_W + 8)
const laneOfRepo = computed(() => new Map(lanes.value.map((l) => [l.repo.lineageId, l])))
const drawn = computed(() => new Set(lanes.value.map((l) => l.repo.lineageId)))
const undrawn = computed(() => repoTree.repos.value.filter((r) => !drawn.value.has(r.lineageId)))
const root = computed(() => repoTree.root.value)
const forkTotal = computed(() => Math.max(0, repoTree.repos.value.length - 1))

/** One hue per lane, stable for the lane's position. */
function laneColor(index: number): string {
  return `hsl(${(index * 67 + 200) % 360} 70% 55%)`
}
function x(lane: number): number {
  return lane * LANE_W + LANE_W / 2 + 4
}
function y(row: number): number {
  return row * ROW_H + ROW_H / 2
}
function edgePath(e: { fromRow: number; fromLane: number; toRow: number; toLane: number }): string {
  // Parent rows are BELOW (older); a fork bends from the parent's lane into the child's.
  const x1 = x(e.fromLane)
  const y1 = y(e.fromRow)
  const x2 = x(e.toLane)
  const y2 = y(e.toRow)
  if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`
  const bend = y1 - ROW_H / 2
  return `M ${x1} ${y1} C ${x1} ${bend} ${x2} ${bend} ${x2} ${Math.max(y2, bend - ROW_H / 2)} L ${x2} ${y2}`
}

function repoOf(row: GraphRow): WidgetRepo | undefined {
  return laneOfRepo.value.get(row.commit.lineageId)?.repo
}
function readable(repo: WidgetRepo | undefined): boolean {
  return !!repo && repo.visibility !== 'metadata'
}
function visibilityLabel(v: RepoVisibility): string {
  return t(`widget.repoTree.visibility.${v}`)
}
function when(ts: number): string {
  return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const installing = ref<string | null>(null)
async function useVersion(row: GraphRow): Promise<void> {
  if (installing.value) return
  installing.value = row.commit.id
  try {
    const widgetId = await installCommit(row.commit.lineageId, row.commit.id)
    if (widgetId) {
      toast.add({ title: t('widget.repoTree.installed', { n: row.commit.n }), color: 'success', icon: 'i-lucide-check' })
      open.value = false
    } else {
      toast.add({ title: t('widget.repoTree.installFailed'), color: 'warning', icon: 'i-lucide-lock' })
    }
  } finally {
    installing.value = null
  }
}

// ---- preview: run one version, read-only, right here ---------------------------------------
// Checked out WITHOUT its path (the clone counter only counts real installs) and run through
// the same sandboxed preview a community post uses, so a reader can see v3 before choosing it.
const preview = shallowRef<{ row: GraphRow; artifact: WidgetArtifact } | null>(null)
const previewing = ref<string | null>(null)
async function showPreview(row: GraphRow): Promise<void> {
  if (previewing.value) return
  if (preview.value?.row.commit.id === row.commit.id) {
    preview.value = null
    return
  }
  previewing.value = row.commit.id
  try {
    const result = await checkout(row.commit.lineageId, row.commit.id, { bodies: 1, withPath: false })
    const body = result?.bodies[row.commit.id]
    if (!result || !body) {
      toast.add({ title: t('widget.repoTree.installFailed'), color: 'warning', icon: 'i-lucide-lock' })
      return
    }
    const versionId = `repo-${row.commit.id}`
    preview.value = {
      row,
      artifact: {
        kind: 'widget',
        title: result.repo.title || root.value?.title || '',
        activeVersionId: versionId,
        versions: [{
          id: versionId,
          prompt: '',
          code: body.code,
          ...(body.files && body.files.length > 1 ? { files: body.files } : {}),
          createdAt: row.commit.createdAt
        }],
        lineage: { id: row.commit.lineageId, createdAt: result.repo.originAt ?? row.commit.createdAt }
      }
    }
  } finally {
    previewing.value = null
  }
}
watch(open, (isOpen) => { if (!isOpen) preview.value = null })

// Same picture the rail shows for a commit (~/composables/widgets/useVersionPictures): this
// device's shot of it first, then the hosted one; a hosted 404 is dropped.
const brokenSrc = ref<Record<string, true>>({})
function thumbFor(row: GraphRow): string | null {
  const src = versionPictures.pictureFor({ commitId: row.commit.id, authorId: row.commit.authorId })
  return src && !brokenSrc.value[src] ? src : null
}
function onThumbError(row: GraphRow, event: Event): void {
  versionPictures.markBroken(row.commit.id)
  const src = (event.target as HTMLImageElement | null)?.getAttribute('src')
  if (src) brokenSrc.value = { ...brokenSrc.value, [src]: true }
}
</script>

<template>
  <!-- On the app's modal layer (overlay 120 / content 130, see app.config.ts): it opens
       from the marketplace listing page (z-110) and the builder, and Nuxt UI's default
       slideover layer sits beneath both — the sheet rendered, invisible, under the page. -->
  <USlideover
    v-model:open="open"
    :title="root?.title || t('widget.repoTree.title')"
    :ui="{ overlay: 'z-[120]', content: 'max-w-xl z-[130]' }"
  >
    <template #description>
      <span v-if="root" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span v-if="root.ownerUsername">{{ t('widget.repoTree.startedBy', { author: root.ownerUsername }) }}</span>
        <span>· {{ t('widget.repoTree.forks', { count: forkTotal }, forkTotal) }}</span>
        <span>· {{ t('widget.repoTree.contributors', { count: repoTree.contributors.value.length }, repoTree.contributors.value.length) }}</span>
      </span>
      <span v-else class="text-xs text-muted">{{ t('widget.repoTree.subtitle') }}</span>
    </template>

    <template #body>
      <div v-if="repoTree.loading.value && !repoTree.tree.value" class="flex items-center gap-2 p-4 text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        {{ t('widget.repoTree.loading') }}
      </div>
      <UAlert
        v-else-if="!repoTree.tree.value"
        color="neutral"
        variant="subtle"
        icon="i-lucide-git-fork"
        :title="t('widget.repoTree.empty')"
        :description="t('widget.repoTree.emptyHint')"
      />
      <div v-else class="flex flex-col gap-4">
        <!-- Yours: what the registry shows of it, and the switches that decide that. -->
        <div v-if="owned && ownedRepo" class="flex flex-col gap-2 rounded-lg border border-default p-3">
          <div class="flex items-center gap-2">
            <UIcon :name="isFork ? 'i-lucide-git-fork' : 'i-lucide-book-marked'" class="size-4 text-primary" />
            <span class="text-sm font-medium text-highlighted">
              {{ isFork ? t('widget.repoTree.owner.titleFork') : t('widget.repoTree.owner.titleWidget') }}
            </span>
            <UBadge size="sm" variant="soft" color="neutral" :label="visibilityLabel(ownedRepo.visibility)" />
          </div>
          <p class="text-xs text-muted">
            {{ ownedRepo.visibility === 'metadata' ? t('widget.repoTree.owner.metadataHint') : t('widget.repoTree.owner.openHint') }}
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <template v-if="ownedRepo.visibility === 'metadata'">
              <UButton
                size="xs"
                :loading="ownerBusy"
                :label="suggested === 'public' ? t('widget.repoTree.owner.publishCodeChat') : t('widget.repoTree.owner.publishCode')"
                @click="openCode(suggested)"
              />
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :disabled="ownerBusy"
                :label="suggested === 'public' ? t('widget.repoTree.owner.publishCode') : t('widget.repoTree.owner.publishCodeChat')"
                @click="openCode(suggested === 'public' ? 'source' : 'public')"
              />
            </template>
            <UButton
              v-else
              size="xs"
              color="neutral"
              variant="ghost"
              :disabled="ownerBusy"
              :label="t('widget.repoTree.owner.stopSharing')"
              @click="updateOwned({ visibility: 'metadata' })"
            />
            <USwitch
              class="ms-auto"
              size="sm"
              :model-value="owned.sync !== false"
              :disabled="ownerBusy"
              :label="t('widget.repoTree.owner.sync')"
              @update:model-value="updateOwned({ sync: !!$event })"
            />
          </div>
        </div>

        <!-- A version running, read-only, before anyone installs it. -->
        <div v-if="preview" class="flex flex-col gap-2 rounded-lg border border-default p-2">
          <div class="flex items-center gap-2 px-1 text-sm">
            <span class="font-semibold tabular-nums text-highlighted">v{{ preview.row.commit.n }}</span>
            <span class="font-mono text-xs text-muted">{{ shortCommitId(preview.row.commit.id) }}</span>
            <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ t('widget.repoTree.previewHint') }}</span>
            <UButton
              size="xs"
              :loading="installing === preview.row.commit.id"
              icon="i-lucide-download"
              :label="t('widget.repoTree.useVersion')"
              @click="useVersion(preview.row)"
            />
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-x"
              :aria-label="t('widget.repoTree.closePreview')"
              @click="preview = null"
            />
          </div>
          <div class="h-72 overflow-hidden rounded-md">
            <CommunityWidgetPreview
              :key="preview.row.commit.id"
              :post-id="`repo-${preview.row.commit.lineageId}-${preview.row.commit.id}`"
              :artifact="preview.artifact"
              eager
              compact
            />
          </div>
        </div>

        <!-- The lanes drawn: the original, each fork beside what it forked. -->
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="lane in lanes"
            :key="lane.repo.lineageId"
            class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-default px-2 py-0.5 text-xs"
          >
            <span class="size-2 shrink-0 rounded-full" :style="{ background: laneColor(lane.index) }" />
            <img v-if="lane.repo.icon?.url" :src="lane.repo.icon.url" alt="" class="size-3.5 rounded-[22%]">
            <span class="truncate">{{ lane.repo.ownerUsername ? `@${lane.repo.ownerUsername}` : lane.repo.title }}</span>
            <UBadge size="sm" variant="soft" color="neutral" :label="visibilityLabel(lane.repo.visibility)" />
            <span v-if="repoTree.hiddenForks.value.get(lane.repo.lineageId)" class="text-muted">
              +{{ repoTree.hiddenForks.value.get(lane.repo.lineageId) }}
            </span>
            <button
              v-if="!repoTree.tree.value?.chain.includes(lane.repo.lineageId)"
              type="button"
              class="text-muted hover:text-highlighted"
              :aria-label="t('widget.repoTree.hideLane')"
              @click="repoTree.collapse(lane.repo.lineageId)"
            >
              <UIcon name="i-lucide-x" class="size-3" />
            </button>
          </span>
        </div>

        <!-- A repo the registry knows but whose versions it never received (a listing
             published before commit history travelled): say so instead of drawing nothing. -->
        <p v-if="!layout.rows.length && !repoTree.loading.value" class="text-sm text-muted">
          {{ t('widget.repoTree.noCommits') }}
        </p>

        <!-- The graph: one row per commit, newest first. -->
        <div class="relative" :style="{ height: `${layout.rows.length * ROW_H}px` }">
          <svg
            class="pointer-events-none absolute left-0 top-0"
            :width="gutter"
            :height="layout.rows.length * ROW_H"
            aria-hidden="true"
          >
            <path
              v-for="(edge, i) in layout.edges"
              :key="i"
              :d="edgePath(edge)"
              fill="none"
              :stroke="laneColor(edge.toLane)"
              stroke-width="2"
              :stroke-dasharray="edge.fork ? '4 3' : undefined"
            />
            <circle
              v-for="row in layout.rows"
              :key="`${row.commit.lineageId}:${row.commit.id}`"
              :cx="x(row.lane)"
              :cy="y(row.row)"
              :r="row.commit.id === currentCommitId ? DOT + 2 : DOT"
              :fill="laneColor(row.lane)"
              :stroke="row.commit.id === currentCommitId ? 'var(--ui-text-highlighted)' : 'var(--ui-bg)'"
              stroke-width="2"
            />
          </svg>

          <div
            v-for="row in layout.rows"
            :key="`r:${row.commit.lineageId}:${row.commit.id}`"
            class="group absolute right-0 flex items-center gap-2 border-b border-default/50 pr-1"
            :style="{ top: `${row.row * ROW_H}px`, height: `${ROW_H}px`, left: `${gutter}px` }"
          >
            <img
              v-if="thumbFor(row)"
              :src="thumbFor(row)!"
              alt=""
              loading="lazy"
              class="h-10 w-14 shrink-0 rounded-md border border-default object-cover object-top"
              @error="onThumbError(row, $event)"
            >
            <div v-else class="h-10 w-14 shrink-0 rounded-md border border-dashed border-default bg-muted" />
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 text-sm">
                <span class="font-semibold tabular-nums text-highlighted">v{{ row.commit.n }}</span>
                <span class="font-mono text-xs text-muted">{{ shortCommitId(row.commit.id) }}</span>
                <UIcon v-if="row.commit.fork" name="i-lucide-git-branch" class="size-3.5 text-primary" :title="t('widget.repoTree.forkPoint')" />
                <UBadge v-if="row.commit.id === currentCommitId" size="sm" color="primary" variant="soft" :label="t('widget.repoTree.youAreHere')" />
              </div>
              <div class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                <CommunityAuthorChip
                  v-if="row.commit.authorId || row.commit.authorUsername"
                  dense
                  :author-id="row.commit.authorId"
                  :author-username="row.commit.authorUsername"
                />
                <span class="truncate">{{ when(row.commit.createdAt) }}</span>
              </div>
            </div>
            <UButton
              v-if="readable(repoOf(row)) && row.commit.hasBody"
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-eye"
              class="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              :class="preview?.row.commit.id === row.commit.id && 'opacity-100'"
              :loading="previewing === row.commit.id"
              :aria-label="t('widget.repoTree.preview')"
              :title="t('widget.repoTree.preview')"
              @click="showPreview(row)"
            />
            <UButton
              v-if="readable(repoOf(row)) && row.commit.hasBody"
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-download"
              class="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              :loading="installing === row.commit.id"
              :label="t('widget.repoTree.useVersion')"
              @click="useVersion(row)"
            />
            <UIcon
              v-else-if="!readable(repoOf(row))"
              name="i-lucide-lock"
              class="size-3.5 shrink-0 text-dimmed"
              :title="t('widget.repoTree.codePrivate')"
            />
          </div>
        </div>

        <!-- Forks not drawn yet: listed, one click to add their lane. -->
        <div v-if="undrawn.length" class="flex flex-col gap-1">
          <p class="text-xs font-medium text-muted">{{ t('widget.repoTree.otherForks', { count: undrawn.length }, undrawn.length) }}</p>
          <button
            v-for="repo in undrawn"
            :key="repo.lineageId"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-elevated"
            @click="repoTree.expand(repo.lineageId)"
          >
            <img v-if="repo.icon?.url" :src="repo.icon.url" alt="" class="size-4 rounded-[22%]">
            <UIcon v-else name="i-lucide-git-fork" class="size-4 text-muted" />
            <span class="min-w-0 flex-1 truncate">{{ repo.ownerUsername ? `@${repo.ownerUsername}` : repo.title }}</span>
            <span class="text-xs text-muted">{{ t('widget.repoTree.versions', { count: repo.commitCount }, repo.commitCount) }}</span>
            <UBadge size="sm" variant="soft" color="neutral" :label="visibilityLabel(repo.visibility)" />
            <UIcon
              :name="repoTree.expanding.value.has(repo.lineageId) ? 'i-lucide-loader-circle' : 'i-lucide-plus'"
              :class="['size-3.5 text-muted', repoTree.expanding.value.has(repo.lineageId) && 'animate-spin']"
            />
          </button>
          <UButton
            v-if="repoTree.tree.value?.more"
            size="xs"
            color="neutral"
            variant="ghost"
            :label="t('widget.repoTree.loadMore')"
            @click="repoTree.loadMore()"
          />
        </div>
      </div>
    </template>
  </USlideover>
</template>
