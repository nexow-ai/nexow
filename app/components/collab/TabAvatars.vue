<script setup lang="ts">
// Who is on this screen, at 16 pixels, inside a screen tab.
//
// TWO CONSTRAINTS SHAPE EVERYTHING HERE.
//
// 1. The tab strip decides what fits by measuring a hidden MIRROR row. So this
//    component renders in both rows, and its width must be identical in each —
//    hence an explicit computed width (a pure function of the collaborator
//    count) rather than "however wide the avatars turn out". `mirror` drops the
//    tooltips and chips, which have no business owning a hover or an aria node
//    inside an aria-hidden row, while keeping the same box.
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
const shown = computed(() => props.people.slice(0, props.max))
const overflow = computed(() => Math.max(0, props.people.length - props.max))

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
    v-else
    class="pointer-events-none inline-flex shrink-0 items-center"
    :style="{ width: `${width}px`, height: `${TAB_AVATAR_PX}px` }"
    :aria-label="mirror ? undefined : t('collab.tab.peopleLabel', { count: people.length })"
    :aria-hidden="mirror ? 'true' : undefined"
  >
    <UAvatarGroup :max="max" size="3xs">
      <template v-if="mirror">
        <UAvatar
          v-for="entry in shown"
          :key="entry.person.id"
          :src="entry.person.avatar ?? undefined"
          :alt="entry.person.name"
          size="3xs"
        />
        <UAvatar v-if="overflow" :alt="`+${overflow}`" size="3xs" />
      </template>

      <template v-else>
        <!-- UChip wraps UAvatar (not the other way round) so the negative margin
             UAvatarGroup injects lands on a real element. A tooltip that renders
             as-child would take the margin and the overlap would collapse. -->
        <UChip
          v-for="entry in shown"
          :key="entry.person.id"
          :show="entry.state !== 'away'"
          :color="CHIP_COLOR[entry.state]"
          size="2xs"
          position="bottom-right"
          inset
        >
          <UTooltip :text="label(entry)">
            <UAvatar
              :src="entry.person.avatar ?? undefined"
              :alt="entry.person.name"
              size="3xs"
              :class="entry.state === 'away' ? 'opacity-55 grayscale' : ''"
            />
          </UTooltip>
        </UChip>
        <UAvatar v-if="overflow" :alt="`+${overflow}`" size="3xs" />
      </template>
    </UAvatarGroup>
  </span>
</template>
