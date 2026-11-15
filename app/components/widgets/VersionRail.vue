<script setup lang="ts">
import type { WidgetVersion, WidgetVersionOrigin } from '~/widgets/db'
import { answerTokens, formatTokens } from '~/codegen/usage'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import { versionOrdinals, type PublicCommit } from '~/widgets/history'
import { commitIdOf, publicCommitIdOf } from '~/widgets/commitId'
import { useVersionPictures } from '~/composables/widgets/useVersionPictures'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { lineageContributors, shortLineageId, type WidgetLineage } from '~/widgets/lineage'

// The version timeline: a narrow rail down the right edge of the widget chat, one
// node per build, newest at the top.
//
// It replaces the "Versions (n)" disclosure that used to sit between the thread and
// the composer — a control that hid the widget's whole history behind a click and,
// once open, ate the conversation's remaining room. A rail costs ~44px, is always
// on, and reads as what it is: a commit line you can jump around.
//
// Each node carries the two facts that make a commit line readable at a glance:
// WHEN it landed and WHO committed it. Both come off the version's immutable
// provenance stamp rather than a live join, so a rename never rewrites history and
// an installed widget keeps showing the author who actually wrote that build.
//
// Clicking a node has two destinations, and `jumpableIds` picks between them:
//  · a version whose originating chat turn is still in THIS thread and belongs to
//    the viewer → `jump`, which walks the transcript back to the message that built
//    it. The rail is then an index into the conversation.
//  · anything else — installed from the marketplace, committed by someone else, or
//    a turn the thread no longer holds → `select`, which LOADS that version as the
//    widget's active code. That is what the rail always did, and it is the only
//    thing a node CAN do when the message behind it isn't here.
// Either way the user stays in the chat, and the loaded node stays marked, so the
// rail still answers "which version am I looking at".
//
// The HOST decides jumpability — it is the side that knows the account and the
// messages — so a node never advertises a jump that would land nowhere.
// ── inherited history ──
//
// A widget that was installed, added from the community or deployed from a library
// entry carries commits that happened before this copy existed (WidgetRecord.ancestry
// — see ~/widgets/history). Their code is not here and never will be: publishing
// carries commit metadata, not every historical body. Their AUTHORS are here, though,
// and so are the fork points, which is the whole of what traceability needs.
//
// So the rail draws one timeline out of two sources: ancestors first, then local
// versions, numbered continuously from inception. `v0` therefore means the same
// commit on every copy of a widget, on anyone's device — which is what makes a
// version number worth quoting at all.
const props = withDefaults(
  defineProps<{
    history: WidgetVersion[]
    /** The version the widget is RUNNING — marked "Loaded". */
    activeVersionId: string | null
    /**
     * The version the EDITOR is showing (useWidgetVersionPick), when it differs from
     * the running one.
     *
     * The two used to be the same thing because clicking a node restored it, so looking
     * at v4 rebuilt the widget on the canvas as a side effect. Now a click only moves
     * the reading head — which means the rail has two marks to draw, not one: what is
     * running, and what you are reading. Absent → they are the same node.
     */
    selectedVersionId?: string | null
    jumpableIds?: string[]
    /** Commits that predate this copy — metadata only, no code. */
    ancestry?: PublicCommit[]
    /** The widget's identity: its traceable id, where it began, what it forked from. */
    lineage?: WidgetLineage
    /** The local widget, so the version tree can offer its owner's controls. */
    widgetId?: string
  }>(),
  { selectedVersionId: null, jumpableIds: () => [], ancestry: () => [], lineage: undefined, widgetId: undefined }
)

const emit = defineEmits<{
  select: [versionId: string]
  jump: [versionId: string]
  /** An inherited commit was clicked: the host fetches its code from the registry
   *  (~/composables/widgets/useRepoInstall importCommit) and selects it. */
  fetch: [commit: { lineageId: string; commitId: string }]
}>()

// Each commit's own picture (~/composables/widgets/useVersionPictures): this device's shot of
// it, else the one its author's browser uploaded, else — for the running version only — the
// widget's live preview. A hosted picture that 404s (nobody rendered that version) is dropped.
const versionPictures = useVersionPictures()
const thumbs = useWidgetThumbnails()
const brokenSrc = ref<Record<string, true>>({})
function thumbFor(node: RailNode): string | null {
  const running = isActive(node) && !!props.widgetId
  const src = versionPictures.pictureFor({
    commitId: node.commitId,
    authorId: node.authorId,
    fallback: running ? thumbs.thumbnailFor?.(props.widgetId!) ?? null : null
  })
  return src && !brokenSrc.value[src] ? src : null
}
function onThumbError(node: RailNode, event: Event): void {
  versionPictures.markBroken(node.commitId)
  const src = (event.target as HTMLImageElement | null)?.getAttribute('src')
  if (src) brokenSrc.value = { ...brokenSrc.value, [src]: true }
}

const { t } = useI18n({ useScope: 'global' })

/** Shared across Chat / Wires / Code (and bots): collapsing is a chrome pref, not
 *  a per-tab or per-widget fact. The rail stays mounted across those tabs, so the
 *  column would already keep its width — persisting means it also survives leaving
 *  the editor and coming back. */
const collapsed = usePersistedBooleanState('nexow-version-rail-collapsed', false)

function toggleCollapsed() {
  collapsed.value = !collapsed.value
}

const treeOpen = ref(false)
/** The commit the widget is running — "you are here" in the tree. */
const activeCommitId = computed(() => {
  const active = props.history.find((v) => v.id === props.activeVersionId)
  return active ? commitIdOf(active) : null
})

/** Set lookup: history can be long and this is read once per node per render. */
const jumpable = computed(() => new Set(props.jumpableIds))

/** One entry on the timeline: an inherited commit, or a local version. */
interface RailNode {
  key: string
  /** Position since inception, 0-based — counts ancestors, so it is stable across
   *  copies of the same widget. */
  n: number
  createdAt: number
  origin: WidgetVersionOrigin
  authorUsername?: string
  authorId?: string
  /** This commit is where the widget forked off another lineage. */
  fork?: boolean
  model?: string
  codeHash?: string
  /** The ordinal this commit arrived with, when it had one. Ancestors published since
   *  history started carrying `n` do; local versions never do. */
  sourceN?: number
  /** Commits trimmed from the record between this node and the next older one. */
  gapAfter?: number
  /** The commit's id and the one it was built on (see ~/widgets/commit). */
  commitId?: string
  parentCommitId?: string
  /** The number of the commit it was built on, when that is NOT the node drawn just
   *  below it — i.e. this commit started a branch ("from v3"). */
  branchFrom?: number
  /** The repo an inherited commit lives in, when its code can be asked for. */
  fetchLineageId?: string
  /** The local version, when this copy holds the code. Ancestors have none. */
  version?: WidgetVersion
}

/** Oldest first, so the numbering runs forwards from inception. */
const chronological = computed<RailNode[]>(() => {
  const nodes: RailNode[] = []
  const ancestors = [...props.ancestry].sort((a, b) => a.createdAt - b.createdAt)
  ancestors.forEach((c, i) => {
    nodes.push({
      key: `a:${c.codeHash ?? `${c.createdAt}:${i}`}`,
      n: 0,
      createdAt: c.createdAt,
      origin: c.origin,
      ...(c.authorUsername ? { authorUsername: c.authorUsername } : {}),
      ...(c.authorId ? { authorId: c.authorId } : {}),
      ...(c.fork ? { fork: true } : {}),
      ...(c.model ? { model: c.model } : {}),
      ...(c.codeHash ? { codeHash: c.codeHash } : {}),
      ...(typeof c.n === 'number' ? { sourceN: c.n } : {}),
      ...(publicCommitIdOf(c) ? { commitId: publicCommitIdOf(c) } : {}),
      ...(c.parentId ? { parentCommitId: c.parentId } : {}),
      // Its own repo when it travelled with one; else the widget this copy is of.
      ...((c.lineageId ?? props.lineage?.id) ? { fetchLineageId: c.lineageId ?? props.lineage?.id } : {})
    })
  })
  // `history` arrives newest-first (the shape the rail displays); reverse it here so
  // both halves are chronological before numbering.
  for (const v of [...props.history].reverse()) {
    const p = v.provenance
    nodes.push({
      key: `v:${v.id}`,
      n: 0,
      createdAt: v.createdAt,
      origin: p?.origin ?? 'ai',
      ...(p?.authorUsername ? { authorUsername: p.authorUsername } : {}),
      ...(p?.authorId ? { authorId: p.authorId } : {}),
      ...(p?.fork ? { fork: true } : {}),
      ...(p?.model ? { model: p.model } : {}),
      ...(p?.codeHash ? { codeHash: p.codeHash } : {}),
      commitId: commitIdOf(v),
      ...(p?.parentCommitId ? { parentCommitId: p.parentCommitId } : {}),
      version: v
    })
  }
  // One numbering for the whole record (~/widgets/commit): the number a commit was
  // stamped or published with, else the old count. Shared with the run prompt and the
  // editor chip through versionOrdinals, so they cannot disagree about what `v4` is.
  const local = versionOrdinals(props.history, props.ancestry)
  let last = -1
  const numbered = nodes.map((node) => {
    const stamped = node.version ? local.get(node.version.id) : node.sourceN
    const n = typeof stamped === 'number' ? stamped : last + 1
    last = Math.max(last, n)
    return { ...node, n }
  })
  // A commit whose parent is not the one drawn just below it started a branch: an owner
  // going back to an older version, or a fork built on someone else's commit.
  const byCommit = new Map(numbered.filter((x) => x.commitId).map((x) => [x.commitId!, x.n]))
  return numbered.map((node, i) => {
    const below = numbered[i - 1]
    if (!node.parentCommitId || !below || below.commitId === node.parentCommitId) return node
    const from = byCommit.get(node.parentCommitId)
    return from === undefined ? node : { ...node, branchFrom: from }
  })
})

/**
 * Newest at the top, the way the rail reads.
 *
 * `gapAfter` is how many commits were trimmed out of the history BELOW this node (the
 * rail reads downwards into the past). A capped history leaves the ordinals honest but
 * discontinuous, and a bare jump from 146 to 100 reads as a bug — so the gap is drawn.
 */
const nodes = computed(() => {
  const newestFirst = [...chronological.value].reverse()
  return newestFirst.map((node, i) => {
    const older = newestFirst[i + 1]
    const missing = older ? node.n - older.n - 1 : 0
    return missing > 0 ? { ...node, gapAfter: missing } : node
  })
})

/** Everyone who has committed to this widget — the "who made this" line the head
 *  card answers with, built from the commit stamps rather than a live join. */
const contributors = computed(() => lineageContributors(
  chronological.value.map((node) => node.version ?? ({
    id: node.key,
    prompt: '',
    code: '',
    createdAt: node.createdAt,
    provenance: {
      origin: node.origin,
      ...(node.authorId ? { authorId: node.authorId } : {}),
      ...(node.authorUsername ? { authorUsername: node.authorUsername } : {})
    }
  } satisfies WidgetVersion)),
  props.lineage
))

// A widget with a hundred commits scrolls its rail, and the loaded one is then
// routinely off-screen — including right after the user loads it from somewhere else
// (a chat chip, the Code tab). Bringing it into view keeps "which version am I on"
// answerable without hunting. Scrolls the TRACK only, never the page: this panel
// lives inside a widget box on a canvas.
const trackEl = ref<HTMLElement | null>(null)
watch(() => [props.selectedVersionId, props.activeVersionId], async () => {
  await nextTick()
  const track = trackEl.value
  // The READING head first: it is the one the user just moved. Falls back to the
  // running node, which is where the reading head is when nothing is picked.
  const node = track?.querySelector<HTMLElement>('.version-node--selected')
    ?? track?.querySelector<HTMLElement>('.version-node--active')
  if (!track || !node || typeof track.scrollTo !== 'function') return
  const offset = node.offsetTop - track.clientHeight / 2 + node.offsetHeight / 2
  track.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' })
})

/** Where this copy came from, phrased for the head card. */
const installedLabel = computed(() => {
  const from = props.lineage?.installedFrom
  if (!from) return ''
  const source = t(`widget.chat.versionRail.source.${from.source}`)
  return from.authorUsername
    ? t('widget.chat.versionRail.installedBy', { source, author: from.authorUsername })
    : t('widget.chat.versionRail.installed', { source })
})

/** One click, two destinations. A version this thread built goes to the turn that
 *  built it; anything else falls back to loading the code, which is the only thing
 *  a node CAN do when the message behind it isn't here (installed copy, pruned
 *  thread, someone else's commit).
 *
 *  An inherited commit has no local code, so it does neither: it is a record of
 *  something that happened elsewhere, and pretending it can be loaded would be a
 *  worse lie than showing it as inert. */
function onNodeClick(node: RailNode) {
  const v = node.version
  if (!v) {
    if (node.commitId && node.fetchLineageId) emit('fetch', { lineageId: node.fetchLineageId, commitId: node.commitId })
    return
  }
  // Branched, not `emit(cond ? 'jump' : 'select', …)`: a typed emit resolves its
  // payload from a literal event name, and a union of names matches no overload.
  if (jumpable.value.has(v.id)) emit('jump', v.id)
  else emit('select', v.id)
}

/** The date AND the time, so a rail spanning several days does not show four nodes
 *  that all claim to be "14:02". Rendered as two spans rather than one formatted
 *  string because a narrow panel stacks them (see the container query) — which CSS
 *  can only do to elements it can address. */
function dayStamp(ts: number): string {
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function clockStamp(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** `Jul 30, 14:02` — the same two facts joined, for the tooltip. */
function stamp(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** The handle recorded at commit time, without the leading `@`. Absent on commits
 *  made in privacy mode, while signed out, or before provenance existed. */
function authorHandle(node: RailNode): string {
  return node.authorUsername?.trim() ?? ''
}

/** Git-style short commit id — from the CONTENT HASH when there is one, because that
 *  is the only commit identity that survives a copy (version ids are re-minted on
 *  every install). Same 7-char spelling the chat's "Widget updated" chip uses, so an
 *  installed widget and the one it came from name the same commit identically. */
function shortId(node: RailNode): string {
  const source = node.codeHash ?? node.version?.id ?? node.key
  return source.replace(/-/g, '').slice(0, 7)
}

/** Token spend, or '' on inherited commits (never published), manual saves and
 *  versions that predate accounting. */
function tokensLabel(node: RailNode): string {
  const usage = node.version?.usage
  return usage && answerTokens(usage) > 0
    ? t('widget.chat.tokensUsed', { count: formatTokens(answerTokens(usage)) })
    : ''
}

/** The prompt for the hover card. CSS clamps it to a few lines; this caps what
 *  reaches the DOM at all, so one novel-length prompt can't bloat every node.
 *  Inherited commits have none — a prompt is the author's own words and never
 *  travels with a published widget. */
function cardPrompt(node: RailNode): string {
  const prompt = node.version?.prompt?.trim() ?? ''
  return prompt.length > 240 ? `${prompt.slice(0, 239)}…` : prompt
}

function isActive(node: RailNode): boolean {
  return !!node.version && node.version.id === props.activeVersionId
}

/** The node the editor tabs are showing. With no pick, that is the running one. */
function isSelected(node: RailNode): boolean {
  if (!node.version) return false
  return node.version.id === (props.selectedVersionId ?? props.activeVersionId)
}

function labelFor(node: RailNode): string {
  const n = node.n
  if (!node.version) return t('widget.chat.versionRail.ancestor', { n })
  const base = isActive(node)
    ? t('widget.chat.versionRail.current', { n })
    : isSelected(node)
      ? t('widget.chat.versionRail.reading', { n })
      : t('widget.chat.versionRail.select', { n })
  return jumpable.value.has(node.version.id)
    ? `${base} — ${t('widget.chat.versionRail.jumpHint')}`
    : base
}
</script>

<template>
  <div class="version-rail" :class="{ 'version-rail--collapsed': collapsed }">
    <!-- The head answers "what IS this widget": its traceable id, who started it,
         everyone who has committed to it, and how this copy got here. The collapse
         control sits AFTER the title so the label stays the thing you read first. -->
    <div class="version-rail-head">
      <div class="version-rail-heading">
      <UPopover
        mode="hover"
        :open-delay="120"
        :close-delay="80"
        :content="{ side: 'left', align: 'start', sideOffset: 8 }"
        :ui="{ content: 'w-64 p-0 overflow-hidden' }"
      >
      <div class="version-rail-label" :aria-label="t('widget.chat.versions', { count: nodes.length })">
        <UIcon name="i-lucide-git-commit-vertical" class="size-3.5 shrink-0" />
        <span class="version-rail-title">{{ t('widget.chat.versionRail.title') }}</span>
      </div>

      <template #content>
        <div class="version-card version-card--head">
          <div class="version-card-head">
            <span class="version-card-n">{{ t('widget.chat.versions', { count: nodes.length }) }}</span>
            <span v-if="lineage" class="version-card-id">{{ shortLineageId(lineage.id) }}</span>
          </div>

          <div v-if="lineage?.originAuthorUsername" class="version-card-meta">
            <span>{{ t('widget.chat.versionRail.startedBy', { author: lineage.originAuthorUsername }) }}</span>
          </div>

          <p v-if="lineage?.forkedFrom" class="version-card-hint">
            <UIcon name="i-lucide-git-branch" class="size-3 shrink-0" />
            {{ lineage.forkedFrom.authorUsername
              ? t('widget.chat.versionRail.forkedFromAuthor', { author: lineage.forkedFrom.authorUsername, n: lineage.forkedFrom.atVersion })
              : t('widget.chat.versionRail.forkedFrom', { n: lineage.forkedFrom.atVersion }) }}
          </p>

          <p v-if="installedLabel" class="version-card-note">{{ installedLabel }}</p>

          <!-- The makers, each reachable: their picture, a link to their profile, and
               the one thing you can actually do with them (message a friend, ask to
               connect otherwise). Attribution you cannot act on is a dead end. -->
          <div v-if="contributors.length" class="version-card-authors">
            <CommunityAuthorChip
              v-for="c in contributors"
              :key="c.authorId ?? c.authorUsername"
              dense
              :author-id="c.authorId"
              :author-username="c.authorUsername"
              :count="c.versions"
            />
          </div>
        </div>
      </template>
    </UPopover>
      </div>

      <!-- The whole tree: every version and fork of this widget, back to its first. -->
      <button
        v-if="lineage && !collapsed"
        type="button"
        class="version-rail-toggle"
        :aria-label="t('widget.repoTree.open')"
        :title="t('widget.repoTree.open')"
        @click.stop="treeOpen = true"
      >
        <UIcon name="i-lucide-git-fork" class="size-3.5" />
      </button>
      <WidgetsRepoTreeSheet
        v-if="lineage"
        v-model:open="treeOpen"
        :lineage-id="lineage.id"
        :current-commit-id="activeCommitId"
        :widget-id="widgetId ?? null"
      />

      <button
        type="button"
        class="version-rail-toggle"
        :aria-expanded="collapsed ? 'false' : 'true'"
        :aria-label="collapsed ? t('widget.chat.versionRail.expand') : t('widget.chat.versionRail.collapse')"
        @click.stop="toggleCollapsed"
      >
        <UIcon
          :name="collapsed ? 'i-lucide-panel-right-open' : 'i-lucide-panel-right-close'"
          class="size-3.5"
        />
      </button>
    </div>

    <div ref="trackEl" class="version-rail-track">
      <!-- Hover card, not a tooltip: what identifies a commit is five facts and a
           sentence of prose, and a tooltip can only be one flat string. `mode="hover"`
           renders a HoverCard whose trigger is `as-child`, so the node stays a plain
           button and its click still selects. -->
      <template v-for="(node, i) in nodes" :key="node.key">
      <UPopover
        mode="hover"
        :open-delay="120"
        :close-delay="80"
        :content="{ side: 'left', align: 'start', sideOffset: 8 }"
        :ui="{ content: 'w-64 p-0 overflow-hidden' }"
      >
        <button
          type="button"
          class="version-node"
          :class="{
            'version-node--active': isActive(node),
            'version-node--selected': isSelected(node) && !isActive(node),
            'version-node--first': i === 0,
            'version-node--last': i === nodes.length - 1,
            'version-node--ancestor': !node.version,
            'version-node--fork': node.fork
          }"
          :aria-current="isActive(node) ? 'true' : undefined"
          :aria-disabled="!node.version && !(node.commitId && node.fetchLineageId) ? 'true' : undefined"
          :aria-label="labelFor(node)"
          @click="onNodeClick(node)"
        >
          <span class="version-node-gutter">
            <span class="version-node-dot">{{ node.n }}</span>
          </span>
          <span class="version-node-meta">
            <span class="version-node-time">
              <span class="version-node-day">{{ dayStamp(node.createdAt) }}</span>
              <span class="version-node-clock">{{ clockStamp(node.createdAt) }}</span>
            </span>
            <span v-if="authorHandle(node)" class="version-node-author">@{{ authorHandle(node) }}</span>
          </span>
          <UIcon
            v-if="node.fork"
            name="i-lucide-git-branch"
            class="version-node-forkmark size-3"
          />
          <UIcon
            v-else-if="node.branchFrom !== undefined"
            name="i-lucide-git-fork"
            class="version-node-forkmark size-3"
          />
          <UIcon
            v-else-if="node.version && jumpable.has(node.version.id)"
            name="i-lucide-corner-down-left"
            class="version-node-jump size-3"
          />
        </button>

        <template #content>
          <div class="version-card">
            <!-- The version's picture as a phone (9:16, like every widget card),
                 fitted over a blurred copy of itself. -->
            <div v-if="thumbFor(node)" class="version-card-stage" data-testid="version-card-stage">
              <img
                :src="thumbFor(node)!"
                alt=""
                aria-hidden="true"
                class="phone-backdrop version-card-wash"
                loading="lazy"
                draggable="false"
              >
              <span class="version-card-phone">
                <img
                  :src="thumbFor(node)!"
                  alt=""
                  class="version-card-thumb"
                  loading="lazy"
                  draggable="false"
                  @error="onThumbError(node, $event)"
                >
              </span>
            </div>
            <div class="version-card-head">
              <span class="version-card-n">v{{ node.n }}</span>
              <span class="version-card-id">{{ shortId(node) }}</span>
              <span v-if="isActive(node)" class="version-card-loaded">
                {{ t('widget.chat.versionRail.loaded') }}
              </span>
              <!-- Reading, not running: the Code and Wires tabs are showing this
                   commit while the widget on the canvas still runs another one. -->
              <span v-else-if="isSelected(node)" class="version-card-reading">
                {{ t('widget.chat.versionRail.readingBadge') }}
              </span>
            </div>

            <div class="version-card-meta">
              <span>{{ stamp(node.createdAt) }}</span>
              <span v-if="tokensLabel(node)">{{ tokensLabel(node) }}</span>
            </div>

            <!-- Who committed this one, reachable from here. -->
            <CommunityAuthorChip
              v-if="authorHandle(node) || node.authorId"
              class="version-card-committer"
              :author-id="node.authorId"
              :author-username="node.authorUsername"
            />

            <p v-if="node.fork" class="version-card-hint">
              <UIcon name="i-lucide-git-branch" class="size-3 shrink-0" />
              {{ t('widget.chat.versionRail.forkedHere') }}
            </p>
            <!-- Built on an older commit than the one drawn below it: a branch. -->
            <p v-else-if="node.branchFrom !== undefined" class="version-card-hint">
              <UIcon name="i-lucide-git-fork" class="size-3 shrink-0" />
              {{ t('widget.chat.versionRail.branchedFrom', { n: node.branchFrom }) }}
            </p>

            <p v-if="cardPrompt(node)" class="version-card-prompt">{{ cardPrompt(node) }}</p>

            <!-- An inherited commit: real, attributable, and not runnable from here.
                 Saying so is the honest alternative to hiding it. -->
            <p v-if="!node.version" class="version-card-note">
              {{ node.commitId && node.fetchLineageId ? t('widget.chat.versionRail.ancestorFetch') : t('widget.chat.versionRail.ancestorNote') }}
            </p>

            <p v-else-if="jumpable.has(node.version.id)" class="version-card-hint">
              <UIcon name="i-lucide-corner-down-left" class="size-3 shrink-0" />
              {{ t('widget.chat.versionRail.jumpHint') }}
            </p>
          </div>
        </template>
      </UPopover>

      <!-- The record was trimmed here. Saying how many commits are missing keeps the
           jump in numbering readable as a fact about the history rather than a glitch
           in the rail. -->
      <p v-if="node.gapAfter" class="version-gap">
        <span class="version-gap-line" aria-hidden="true" />
        {{ t('widget.chat.versionRail.trimmed', { n: node.gapAfter }, node.gapAfter) }}
      </p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.version-rail {
  position: relative;
  display: flex;
  /* Title + collapse control on one line, still wide enough for `Aug 7 12:34 AM`
     beside the dot. The extra quarter-rem is the button's reserved seat. */
  width: 8.25rem;
  flex-shrink: 0;
  flex-direction: column;
  min-height: 0;
  gap: 0.25rem;
  border-left: 1px solid color-mix(in oklch, var(--ui-border) 65%, transparent);
  /* Leave room for the active-dot halo (3px ring) — the track clips overflow-x,
     so padding must live inside that clip box, not only on this outer shell. */
  padding-left: 0.15rem;
  transition: width 0.28s cubic-bezier(0.32, 0.72, 0, 1);
}

.version-rail--collapsed {
  width: 1.5rem;
  overflow: hidden;
  padding-left: 0;
}

.version-rail-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.15rem;
  /* Align with the node gutter + meta column below, not the rail's left edge. */
  padding: 0.15rem 0.15rem 0 4px;
  color: var(--ui-text-dimmed);
}

.version-rail--collapsed .version-rail-head {
  justify-content: center;
  padding: 0.15rem 0 0;
}

/* The popover root is a block that wants the full row. Pin it so it cannot
   cover the toggle — that is what made the button invisible. */
.version-rail-heading {
  min-width: 0;
  flex: 1;
  overflow: hidden;
}

.version-rail-heading :deep(> *) {
  max-width: 100%;
}

.version-rail-label {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.3rem;
}

.version-rail--collapsed .version-rail-heading {
  display: none;
}

.version-rail-title {
  overflow: hidden;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-rail-toggle {
  display: inline-flex;
  z-index: 1;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 0.3rem;
  background: color-mix(in oklch, var(--ui-text) 7%, transparent);
  color: var(--ui-text-muted);
  transition:
    color 0.15s ease,
    background 0.15s ease;
}

.version-rail-toggle:hover {
  background: color-mix(in oklch, var(--ui-text) 14%, transparent);
  color: var(--ui-text-highlighted);
}

.version-rail-toggle:focus-visible {
  outline: 1px solid color-mix(in oklch, var(--ui-primary) 55%, transparent);
  outline-offset: 1px;
}

/* A long-lived widget accumulates commits without limit, so the track scrolls. The
   scrollbar is present but invisible until the rail is hovered: a permanent bar in a
   column this narrow costs more room than it earns, and a hidden one leaves no hint
   that there is more history above or below. */
.version-rail-track {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  /* Keep the active-dot's 3px box-shadow inside the overflow clip so the left
     edge of the green sphere isn't shaved flat against the rail border. */
  padding-left: 4px;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
  opacity: 1;
  transition:
    scrollbar-color 0.2s ease,
    opacity 0.2s ease;
}

.version-rail--collapsed .version-rail-track {
  opacity: 0;
  pointer-events: none;
}

.version-rail:hover .version-rail-track {
  scrollbar-color: color-mix(in oklch, var(--ui-border) 90%, transparent) transparent;
}

.version-rail-track::-webkit-scrollbar {
  width: 4px;
}

.version-rail-track::-webkit-scrollbar-thumb {
  border-radius: 9999px;
  background: transparent;
  transition: background 0.2s ease;
}

.version-rail:hover .version-rail-track::-webkit-scrollbar-thumb {
  background: color-mix(in oklch, var(--ui-border) 90%, transparent);
}

/* One commit on the line: numbered dot in a fixed gutter, then when it landed and
   who committed it. The gutter is fixed-width so every dot — and therefore the line
   through them — stays on one axis however long the metadata beside it runs. */
.version-node {
  position: relative;
  display: flex;
  width: 100%;
  flex-shrink: 0;
  align-items: flex-start;
  gap: 0.4rem;
  padding-block: 0.25rem;
  text-align: left;
  cursor: pointer;
}

.version-node-gutter {
  position: relative;
  display: flex;
  flex-shrink: 0;
  justify-content: center;
  width: 1.15rem;
  align-self: stretch;
}

/* The line itself, drawn per node so the track never has to be measured. The
   first/last nodes draw only the half that points at their neighbour, so the
   timeline starts and ends ON a dot instead of trailing into nothing. */
.version-node-gutter::before {
  content: '';
  position: absolute;
  top: calc(-0.25rem - 1px);
  bottom: calc(-0.25rem - 1px);
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: color-mix(in oklch, var(--ui-border) 85%, transparent);
}

.version-node--first .version-node-gutter::before {
  top: 9px;
}

.version-node--last .version-node-gutter::before {
  bottom: calc(100% - 9px);
}

.version-node-dot {
  position: relative;
  z-index: 1;
  display: inline-flex;
  min-width: 1.15rem;
  height: 1.15rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  padding-inline: 0.15rem;
  font-size: 9px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
  transition:
    color 0.15s,
    border-color 0.15s,
    background 0.15s,
    box-shadow 0.15s;
}

.version-node:hover .version-node-dot {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  color: var(--ui-primary);
}

/* When + who, stacked beside the dot. `min-width: 0` so a long handle truncates
   instead of widening the rail and pushing the timeline off its axis. */
.version-node-meta {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  padding-top: 1px;
}

.version-node-time {
  display: flex;
  gap: 0.25rem;
  font-size: 9px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  white-space: nowrap;
  color: var(--ui-text-dimmed);
  opacity: 0.7;
}

.version-node-author {
  overflow: hidden;
  font-size: 8.5px;
  font-weight: 550;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-text-dimmed);
  opacity: 0.55;
}

/* Only shown on versions whose build turn is still in this thread (see jumpableIds). */
.version-node-jump {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--ui-text-dimmed);
  opacity: 0;
  transition: opacity 0.15s;
}

.version-node:hover .version-node-time,
.version-node:hover .version-node-author {
  opacity: 1;
}

.version-node:hover .version-node-jump {
  opacity: 0.75;
}

/* The version the widget is actually running right now. */
.version-node--active .version-node-dot {
  border-color: transparent;
  background: var(--ui-primary);
  color: var(--ui-bg);
  box-shadow: 0 0 0 3px color-mix(in oklch, var(--ui-primary) 18%, transparent);
}

.version-node--active .version-node-time {
  color: var(--ui-primary);
  opacity: 1;
}

.version-node--active .version-node-author {
  color: var(--ui-primary);
  opacity: 0.8;
}

/* The version the EDITOR is reading, while the widget runs another one. Drawn as a
   hollow ring rather than a filled dot: the filled dot means "this is live", and two
   filled marks on one rail would say the widget is running both. */
.version-node--selected .version-node-dot {
  border-color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  color: var(--ui-primary);
  box-shadow: 0 0 0 3px color-mix(in oklch, var(--ui-primary) 10%, transparent);
}

.version-node--selected .version-node-time {
  color: var(--ui-primary);
  opacity: 0.85;
}

/* A widget box can be dragged narrow, and a 7.5rem rail beside a 12rem conversation
   is the rail winning an argument it should lose. Below that, the stamp stacks and
   the handle retreats into the tooltip — nothing is lost, it is just one hover away.
   Keyed to the chat row (PromptChat marks it a container), because what matters is
   how much room the CONVERSATION has, which the rail's own fixed width can't say. */
@container widget-chat (max-width: 22rem) {
  .version-rail:not(.version-rail--collapsed) {
    width: 4.5rem;
  }

  .version-rail-title {
    display: none;
  }

  .version-rail-head {
    justify-content: center;
    padding-left: 0;
  }

  .version-node-time {
    flex-direction: column;
    gap: 0;
  }

  .version-node-author {
    display: none;
  }
}

/* Narrower still — a widget box dragged to a column. Even a stacked stamp is wider
   than the conversation can spare, so the rail becomes what it fundamentally is: a
   spine of numbered dots. Every fact it dropped is in the hover card, and the click
   target is unchanged. */
@container widget-chat (max-width: 15rem) {
  .version-rail:not(.version-rail--collapsed) {
    width: 1.85rem;
    padding-left: 0.15rem;
  }

  .version-rail-head {
    justify-content: center;
    padding-left: 0;
  }

  .version-rail-title,
  .version-rail-heading,
  .version-node-meta,
  .version-node-jump,
  .version-node-forkmark {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .version-rail,
  .version-rail-track,
  .version-rail-toggle {
    transition: none;
  }
}

/* ── the hover card ──
   Unscoped-safe: the popover content is portalled to <body>, so these rules must
   reach it. They do, because scoped styles attribute the elements this component
   RENDERS, wherever they end up in the DOM — the portal moves the nodes, not their
   data-v attribute. */
.version-card {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.55rem 0.65rem;
}

.version-card-head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

/* The commit's own picture: what this version looked like when its author ran it. */
.version-card-stage {
  position: relative;
  display: flex;
  justify-content: center;
  height: 10rem;
  margin: -0.55rem -0.65rem 0.2rem;
  padding: 0.5rem;
  overflow: hidden;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}

.version-card-wash {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.version-card-phone {
  position: relative;
  height: 100%;
  aspect-ratio: 9 / 16;
  overflow: hidden;
  border-radius: 0.6rem;
  background: var(--ui-bg-elevated);
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.14),
    0 8px 18px -10px rgb(0 0 0 / 0.5);
}

.version-card-thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.version-card-n {
  font-size: 12px;
  font-weight: 700;
  color: var(--ui-text-highlighted);
}

.version-card-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.5px;
  color: var(--ui-primary);
  opacity: 0.9;
}

.version-card-loaded {
  margin-left: auto;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  padding: 0.05rem 0.35rem;
  font-size: 9px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--ui-primary);
}

/* Reading, not running — the neutral twin of .version-card-loaded. */
.version-card-reading {
  margin-left: auto;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 16%, transparent);
  padding: 0.05rem 0.35rem;
  font-size: 9px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--ui-text-muted);
}

/* The facts that don't need prose: when, who, what it cost. */
.version-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
}

.version-card-meta > span + span::before {
  content: '·';
  margin-right: 0.35rem;
}

/* The prompt that produced it — the one thing that actually distinguishes two
   versions committed a minute apart. Clamped so a long ask can't grow a card taller
   than the panel it hovers over. */
.version-card-prompt {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  line-clamp: 4;
  overflow: hidden;
  border-top: 1px solid color-mix(in oklch, var(--ui-border) 70%, transparent);
  padding-top: 0.35rem;
  font-size: 11px;
  line-height: 1.45;
  color: var(--ui-text-muted);
}

.version-card-hint {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-primary);
  opacity: 0.85;
}

/* Something true about this commit that is not an affordance — "the code isn't
   here", "installed from the marketplace". Deliberately not accent-coloured: it is
   a fact, not something to click. */
.version-card-note {
  font-size: 10px;
  line-height: 1.4;
  color: var(--ui-text-dimmed);
}

/* Everyone who has committed, on the head card — each an actionable person chip
   (see CommunityAuthorChip), not just a handle. */
.version-card-authors {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  border-top: 1px solid color-mix(in oklch, var(--ui-border) 70%, transparent);
  padding-top: 0.35rem;
}

.version-card-committer {
  align-self: flex-start;
}

/* ── inherited commits ──
   Real commits by real people whose CODE is not on this device. Drawn hollow: the
   timeline is continuous (they are part of this widget's record), but nothing about
   them invites a click, because loading them is the one thing they cannot do. */
.version-node--ancestor {
  cursor: default;
}

.version-node--ancestor .version-node-dot {
  border-style: dashed;
  background: transparent;
  opacity: 0.75;
}

.version-node--ancestor .version-node-meta {
  opacity: 0.6;
}

.version-node--ancestor:hover .version-node-dot {
  border-color: var(--ui-border);
  color: var(--ui-text-dimmed);
}

/* A break in the record. The connecting line goes dotted through the gutter so the
   timeline still reads as one line, while making clear it is not continuous here. */
.version-gap {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.15rem 0;
  font-size: 0.6rem;
  line-height: 1.2;
  color: var(--ui-text-dimmed);
  opacity: 0.75;
}

.version-gap-line {
  flex-shrink: 0;
  align-self: stretch;
  width: 1.15rem;
  background-image: linear-gradient(
    to bottom,
    color-mix(in oklch, var(--ui-border) 85%, transparent) 50%,
    transparent 50%
  );
  background-position: center;
  background-repeat: repeat-y;
  background-size: 1px 4px;
}

/* The commit where this widget split off someone else's — the one node on the line
   that is about identity rather than code. */
.version-node-forkmark {
  flex-shrink: 0;
  color: var(--ui-primary);
  opacity: 0.8;
}

.version-node--fork .version-node-dot {
  border-color: color-mix(in oklch, var(--ui-primary) 60%, var(--ui-border));
}
</style>
