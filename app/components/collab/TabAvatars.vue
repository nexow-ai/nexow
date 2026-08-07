<script setup lang="ts">
// Who is on this screen, at 16 pixels, inside a screen tab.
//
// TWO CONSTRAINTS SHAPE EVERYTHING HERE.
//
// 1. The tab strip decides what fits by measuring a hidden MIRROR row. So the
//    width is an explicit computed value — a pure function of the collaborator
//    count — rather than "however wide the avatars turn out", and `mirror`
//    renders that same box empty.
//
// 2. The stack is INERT. The tab is already draggable, click-to-activate and
//    dblclick-to-rename; a fourth interactive target inside it fights all three,
//    and pointer events inside a draggable subtree are unreliable in Firefox.
//    The stack informs; the context menu acts.

import { computed } from 'vue'
import type { CollabPresence, CollabPresenceState } from '~/collab/presence'
import { TAB_AVATAR_PX, TAB_STACK_MAX, stackCircles, stackWidthPx } from '~/collab/tabAvatars'

const props = withDefaults(
  defineProps<{
    people: { person: CollabPresence; state: CollabPresenceState }[]
    /** Faces before the rest collapse into "+N". */
    max?: number
    /** 'avatars' on a roomy header, 'count' once it is compact or on a phone. */
    mode?: 'avatars' | 'count'
    /** Rendered inside the hidden measuring row. */
    mirror?: boolean
  }>(),
  { max: TAB_STACK_MAX, mode: 'avatars' }
)

const { t } = useI18n({ useScope: 'global' })

const circles = computed(() => stackCircles(props.people.length, props.max))
const width = computed(() => stackWidthPx(circles.value))

const CHIP_COLOR: Record<CollabPresenceState, 'success' | 'primary' | 'warning' | 'neutral'> = {
  editing: 'success',
  viewing: 'primary',
  idle: 'warning',
  away: 'neutral'
}

function label(entry: { person: CollabPresence; state: CollabPresenceState }): string {
  const who = t(`collab.tab.presence.${entry.state}`, { name: entry.person.name })
  return `${who} · ${t(`collab.tab.roleSuffix.${entry.person.role}`)}`
}

// --- notes on the template, kept here on purpose --------------------------
//
// Every branch below is a SINGLE root node with no sibling comment. A comment
// node in the template makes the component multi-root, which silently turns off
// attribute fallthrough — and this component is measured through its root.
//
// THE MIRROR ROW IS A SPACER, NOT A COPY. Width is declared rather than
// measured, so an empty box of the same width is exactly as accurate as a
// duplicate stack, and carries no risk of an aria node or a hover target inside
// an aria-hidden row.
//
// UAvatarGroup OWNS THE TRUNCATION: it takes every child, keeps `max` of them
// and renders its own "+N". Slicing here first would produce two overflow
// bubbles.
//
// THE NESTING IS LOAD-BEARING. The group applies its ring and negative margin to
// each child's ROOT ELEMENT. UChip sets `inheritAttrs: false` and forwards attrs
// to its inner slot, so a chip on the outside would hand the margin to the
// avatar and leave the chip's own box unshifted — the overlap collapses.
// UTooltip forwards through Reka's as-child trigger, which merges onto the chip
// root. Hence tooltip outside, chip inside.
</script>

<template>
  <span
    v-if="mode === 'count'"
    class="pointer-events-none flex shrink-0 items-center gap-0.5 text-[10px] font-medium text-primary"
    :aria-label="mirror ? undefined : t('collab.tab.hereCount', { count: people.length })"
    :aria-hidden="mirror ? 'true' : undefined"
  >
    <UIcon name="i-lucide-users" class="size-3" />{{ people.length }}
  </span>

  <span
    v-else-if="mirror"
    aria-hidden="true"
    class="pointer-events-none inline-block shrink-0"
    :style="{ width: `${width}px`, height: `${TAB_AVATAR_PX}px` }"
  />

  <span
    v-else
    class="pointer-events-none inline-flex shrink-0 items-center"
    :style="{ width: `${width}px`, height: `${TAB_AVATAR_PX}px` }"
    :aria-label="t('collab.tab.peopleLabel', { count: people.length })"
  >
    <UAvatarGroup :max="max" size="3xs">
      <UTooltip v-for="entry in people" :key="entry.person.id" :text="label(entry)">
        <UChip
          :show="entry.state !== 'away'"
          :color="CHIP_COLOR[entry.state]"
          size="2xs"
          position="bottom-right"
          inset
        >
          <UAvatar
            :src="entry.person.avatar ?? undefined"
            :alt="entry.person.name"
            size="3xs"
            :class="entry.state === 'away' ? 'opacity-55 grayscale' : ''"
          />
        </UChip>
      </UTooltip>
    </UAvatarGroup>
  </span>
</template>
