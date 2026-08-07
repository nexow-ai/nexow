<script setup lang="ts">
// The mark of the site a widget is embedding, for the panel's 28px thumbnail.
//
// An embed widget has no usable capture (its sandbox is hidden and blank — see
// ~/composables/widgets/useWidgetEmbeds), and a white rectangle is a worse answer
// than no picture at all. Its logo is: it is the one thing that tells a row of
// embeds apart at a glance.
//
// Three rungs, handled by CommunityLinkProviderLogo: the platform's brand mark
// for a site the registry knows (YouTube, X, …), the site's own /favicon.ico for
// everything else, then a glyph when that 404s. No network for rung 1, one cached
// icon request for rung 2, and nothing to resolve or store either way.
import { detectLinkProviderId } from '~/utils/community/linkProviders'
import { faviconUrl } from '~/utils/dashboard/embedTarget'

const props = withDefaults(defineProps<{
  url: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
}>(), {
  size: 'md'
})

const provider = computed(() => detectLinkProviderId(props.url))
const icon = computed(() => faviconUrl(props.url))
</script>

<template>
  <CommunityLinkProviderLogo :provider="provider" :icon-url="icon" :size="size" />
</template>
