<script setup lang="ts">
// Renders a social text body with linked @mentions (→ /<username>) and
// clickable #hashtags (→ Community feed filtered to the tag). Inherits the
// parent's typography — this is a fragment, not a block.
import { tokenizeSocialText, type SocialToken } from '~/utils/community/textTokens'

const props = defineProps<{ body: string }>()
const { openTag } = useCommunityHashtag()

const tokens = computed(() => tokenizeSocialText(props.body))

function mentionPath(token: SocialToken): string {
  return `/${token.text.slice(1)}`
}
</script>

<template>
  <template v-for="token in tokens" :key="token.key">
    <NuxtLink
      v-if="token.type === 'mention'"
      :to="mentionPath(token)"
      class="font-medium text-primary hover:underline"
      @click.stop
    >{{ token.text }}</NuxtLink>
    <button
      v-else-if="token.type === 'hashtag'"
      type="button"
      class="font-medium text-primary hover:underline"
      @click.stop="openTag(token.text)"
    >{{ token.text }}</button>
    <template v-else>{{ token.text }}</template>
  </template>
</template>
