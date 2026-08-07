<script setup lang="ts">
// One live tab's avatar stack, with its own channel.
//
// A component rather than a loop inside ScreenTabs because a Sponsor can have
// several screens live at once, and `useCollabSession` is one-session-shaped.
// Letting Vue own the per-tab lifecycle means a tab that stops being live
// unmounts, which releases its channel — no bookkeeping to get wrong.
//
// It renders in BOTH the visible tab row and the hidden mirror row, which is
// safe because the session registry is ref-counted: two mounts share one socket.

const props = defineProps<{
  sessionId: string
  max?: number
  mode?: 'avatars' | 'count'
  mirror?: boolean
}>()

// Presence only — no `enabled`, so a tab keeps showing who is on a screen you
// are not currently looking at. That is the point of the tab badge; cursors are
// what stop when the screen isn't visible.
const { roster } = useCollabSession(() => props.sessionId)
</script>

<template>
  <CollabTabAvatars
    v-if="roster.length"
    :people="roster"
    :max="props.max"
    :mode="props.mode"
    :mirror="props.mirror"
  />
</template>
