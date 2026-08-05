<script setup lang="ts">
// The preview of a widget that embeds a site, for the panel's thumbnail popover.
//
// It replaces a capture that could only ever be white: the host paints the real
// page OVER the sandbox, so the rasterizer (which runs inside the sandbox)
// photographs a hidden, empty document — that is the blank card this fixes.
//
// Three rungs, best first:
//
//   1. a real viewer, for a URL that is embeddable BY DESIGN (YouTube, Vimeo,
//      Spotify, …): the player itself, framed exactly as the canvas frames it;
//   2. the page's own preview image (og:image), unfurled server-side — this is
//      what gives an ordinary site (a newspaper, a docs page) a real picture;
//   3. its identity — mark, name, host — when the page publishes no image or the
//      unfurl is not available (signed out, blocked). Never a blank rectangle.
//
// Rung 1 costs no round trip and rung 3 costs none either, so the only request is
// rung 2's unfurl, cached per URL for the session (see useSitePreview).
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'
import { siteHost } from '~/utils/dashboard/embedTarget'

const props = defineProps<{ url: string; title?: string }>()

const { snapshotFor, isResolving, resolveSite } = useSitePreview()

/** A media URL resolves to a player; a plain page resolves to nothing here and
 *  falls through to the unfurl. */
const player = computed(() => {
  const media = tryResolveMediaEmbed(props.url, props.title ? { title: props.title } : {})
  return media?.kind === 'iframe' && media.provider !== 'web' ? media : null
})

const snapshot = computed(() => snapshotFor(props.url))
const host = computed(() => siteHost(props.url))
// The widget's own name is captioned right under this, and an embed widget is
// named after its site by default — printing "bloomberg.com" twice, one line
// apart, reads as a rendering bug rather than as an address.
const showHost = computed(() => host.value.toLowerCase() !== (props.title ?? '').trim().toLowerCase())
const siteName = computed(() => snapshot.value?.siteName || snapshot.value?.title || host.value)
const loading = computed(() => isResolving(props.url))

// Only a plain page needs unfurling — a player is already the page. Resolved on
// mount because this component only exists while its popover is open.
onMounted(() => {
  if (!player.value) void resolveSite(props.url)
})
watch(() => props.url, (url) => {
  if (!player.value) void resolveSite(url)
})
</script>

<template>
  <div class="w-full">
    <div class="relative aspect-video w-full overflow-hidden bg-elevated">
      <iframe
        v-if="player"
        :key="player.url"
        :src="player.url"
        :title="player.title"
        :allow="player.allow"
        :sandbox="player.sandbox"
        class="absolute inset-0 size-full border-0"
        loading="lazy"
        :referrerpolicy="player.referrerPolicy || 'strict-origin-when-cross-origin'"
      />

      <img
        v-else-if="snapshot?.thumbnailUrl"
        :src="snapshot.thumbnailUrl"
        :alt="siteName"
        class="absolute inset-0 size-full object-cover"
        referrerpolicy="no-referrer"
        draggable="false"
      >

      <!-- No image to show: say which site this is, rather than showing a blank
           frame that reads as a broken preview. -->
      <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
        <LibrarySiteIcon :url="url" />
        <p class="max-w-full truncate text-xs font-medium text-highlighted">{{ siteName }}</p>
        <p v-if="loading" class="text-[11px] text-dimmed">{{ $t('library.sitePreviewLoading') }}</p>
        <p v-else class="text-[11px] text-dimmed">{{ $t('library.sitePreviewUnavailable') }}</p>
      </div>
    </div>

    <!-- The address: what says this widget is a window onto something outside the
         app, and how a wrong URL gets spotted. -->
    <p v-if="showHost" class="flex items-center gap-1.5 border-t border-default px-2 py-1 text-[11px] text-muted">
      <UIcon name="i-lucide-globe" class="size-3 shrink-0 text-dimmed" />
      <span class="min-w-0 flex-1 truncate">{{ host }}</span>
    </p>
  </div>
</template>
