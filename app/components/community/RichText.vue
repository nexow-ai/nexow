<script setup lang="ts">
// Renders a social text body with linked @mentions (→ /<username>), clickable
// #hashtags (→ Community feed filtered to the tag) and plain http(s) links
// (→ new tab, out of the app). Inherits the parent's typography — this is a
// fragment, not a block.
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
    <!-- Plain external link: leaves the app in a new tab. @click.stop so a link
         inside a clickable card never also triggers the card. -->
    <a
      v-if="token.type === 'link'"
      :href="token.text"
      target="_blank"
      rel="noopener noreferrer nofollow"
      class="break-all font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
      @click.stop
    >{{ token.text }}</a>
    <a
      v-else-if="token.type === 'mention'"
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
