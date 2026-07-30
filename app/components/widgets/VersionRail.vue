<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { formatTokens, totalTokens } from '~/codegen/usage'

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
const props = withDefaults(
  defineProps<{
    history: WidgetVersion[]
    activeVersionId: string | null
    jumpableIds?: string[]
  }>(),
  { jumpableIds: () => [] }
)

const emit = defineEmits<{ select: [versionId: string]; jump: [versionId: string] }>()

const { t } = useI18n({ useScope: 'global' })

/** Set lookup: history can be long and this is read once per node per render. */
const jumpable = computed(() => new Set(props.jumpableIds))

/** One click, two destinations. A version this thread built goes to the turn that
 *  built it; anything else falls back to loading the code, which is the only thing
 *  a node CAN do when the message behind it isn't here (installed copy, pruned
 *  thread, someone else's commit). */
function onNodeClick(v: WidgetVersion) {
  // Branched, not `emit(cond ? 'jump' : 'select', …)`: a typed emit resolves its
  // payload from a literal event name, and a union of names matches no overload.
  if (jumpable.value.has(v.id)) emit('jump', v.id)
  else emit('select', v.id)
}

/** Human version number: history is newest-first, so the top node is the highest. */
function versionNumber(index: number): number {
  return props.history.length - index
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

/** The handle recorded at commit time, without the leading `@`. Absent on versions
 *  committed in privacy mode, while signed out, or before provenance existed. */
function authorHandle(v: WidgetVersion): string {
  return v.provenance?.authorUsername?.trim() ?? ''
}

/** Git-style short commit id from the version UUID (dashes stripped, first 7 chars)
 *  — the same spelling the chat's "Widget updated" chip and the Code tab use, so the
 *  three surfaces name a version identically. */
function shortId(versionId: string): string {
  return versionId.replace(/-/g, '').slice(0, 7)
}

/** `v3 · a1b2c3d · Jul 30, 14:02 · @alex · 1.2k tokens — the prompt that produced it` */
function tooltipFor(v: WidgetVersion, index: number): string {
  const parts = [`v${versionNumber(index)}`, shortId(v.id), stamp(v.createdAt)]
  const handle = authorHandle(v)
  if (handle) parts.push(`@${handle}`)
  if (v.usage) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(totalTokens(v.usage)) }))
  const meta = parts.join(' · ')
  const prompt = v.prompt?.trim()
  const head = prompt ? `${meta} — ${prompt.length > 64 ? `${prompt.slice(0, 63)}…` : prompt}` : meta
  return jumpable.value.has(v.id) ? `${head}\n${t('widget.chat.versionRail.jumpHint')}` : head
}

function labelFor(v: WidgetVersion, index: number): string {
  const n = versionNumber(index)
  const base = v.id === props.activeVersionId
    ? t('widget.chat.versionRail.current', { n })
    : t('widget.chat.versionRail.select', { n })
  return jumpable.value.has(v.id) ? `${base} — ${t('widget.chat.versionRail.jumpHint')}` : base
}
</script>

<template>
  <div class="version-rail">
    <UTooltip :text="t('widget.chat.versions', { count: history.length })" :content="{ side: 'left' }">
      <div class="version-rail-head" :aria-label="t('widget.chat.versions', { count: history.length })">
        <UIcon name="i-lucide-git-commit-vertical" class="size-3.5" />
      </div>
    </UTooltip>

    <div class="version-rail-track">
      <UTooltip
        v-for="(v, i) in history"
        :key="v.id"
        :text="tooltipFor(v, i)"
        :content="{ side: 'left' }"
      >
        <button
          type="button"
          class="version-node"
          :class="{
            'version-node--active': v.id === activeVersionId,
            'version-node--first': i === 0,
            'version-node--last': i === history.length - 1
          }"
          :aria-current="v.id === activeVersionId ? 'true' : undefined"
          :aria-label="labelFor(v, i)"
          @click="onNodeClick(v)"
        >
          <span class="version-node-gutter">
            <span class="version-node-dot">{{ versionNumber(i) }}</span>
          </span>
          <span class="version-node-meta">
            <span class="version-node-time">
              <span class="version-node-day">{{ dayStamp(v.createdAt) }}</span>
              <span class="version-node-clock">{{ clockStamp(v.createdAt) }}</span>
            </span>
            <span v-if="authorHandle(v)" class="version-node-author">@{{ authorHandle(v) }}</span>
          </span>
          <UIcon
            v-if="jumpable.has(v.id)"
            name="i-lucide-corner-down-left"
            class="version-node-jump size-3"
          />
        </button>
      </UTooltip>
    </div>
  </div>
</template>

<style scoped>
.version-rail {
  display: flex;
  /* Wide enough for `Jul 30, 14:02` on one line beside the dot. The rail earns the
     extra room by answering "when, and by whom" without a hover. */
  width: 6.75rem;
  flex-shrink: 0;
  flex-direction: column;
  min-height: 0;
  gap: 0.25rem;
  border-left: 1px solid color-mix(in oklch, var(--ui-border) 65%, transparent);
  padding-left: 0.25rem;
}

.version-rail-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  padding-top: 0.15rem;
  color: var(--ui-text-dimmed);
}

.version-rail-track {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: none;
}

.version-rail-track::-webkit-scrollbar {
  display: none;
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
  gap: 0.3rem;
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

/* A widget box can be dragged narrow, and a 6.75rem rail beside a 12rem conversation
   is the rail winning an argument it should lose. Below that, the stamp stacks and
   the handle retreats into the tooltip — nothing is lost, it is just one hover away.
   Keyed to the chat row (PromptChat marks it a container), because what matters is
   how much room the CONVERSATION has, which the rail's own fixed width can't say. */
@container widget-chat (max-width: 22rem) {
  .version-rail {
    width: 4.15rem;
  }

  .version-node-time {
    flex-direction: column;
    gap: 0;
  }

  .version-node-author {
    display: none;
  }
}
</style>
