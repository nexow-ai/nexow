<script setup lang="ts">
// Renders a social text body with linked @mentions (→ /<username>) and
// clickable #hashtags (→ Community feed filtered to the tag). Inherits the
// parent's typography — this is a fragment, not a block.
import { tokenizeSocialText, type SocialToken } from '~/utils/community/textTokens'

const props = defineProps<{ body: string }>()
const { openTag } = useCommunityHashtag()
const { openCommunityProfile } = useCommunity()

const tokens = computed(() => tokenizeSocialText(props.body))

function mentionPath(token: SocialToken): string {
  return `/${token.text.slice(1)}`
}

// Plain <a> + guard (not NuxtLink): plain clicks route through
// openCommunityProfile (in-panel peek on the dashboard, page elsewhere);
// modified clicks keep native link behavior (new tab, etc.).
function onMentionClick(event: MouseEvent, token: SocialToken) {
  event.stopPropagation()
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  openCommunityProfile(token.text)
}
</script>

<template>
  <template v-for="token in tokens" :key="token.key">
    <a
      v-if="token.type === 'mention'"
      :href="mentionPath(token)"
      class="font-medium text-primary hover:underline"
      @click="onMentionClick($event, token)"
    >{{ token.text }}</a>
    <button
      v-else-if="token.type === 'hashtag'"
      type="button"
      class="font-medium text-primary hover:underline"
      @click.stop="openTag(token.text)"
    >{{ token.text }}</button>
    <template v-else>{{ token.text }}</template>
  </template>
</template>
