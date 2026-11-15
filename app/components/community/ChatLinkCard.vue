<script setup lang="ts">
// The WhatsApp-style card under a chat message that contains a link: title,
// description, picture and the site's logo, playable in place when the source is
// a video. Shared by every thread (DMs, groups, rooms) so a link reads the same
// everywhere.
//
// Resolved when the card scrolls near the viewport (a long thread of links must
// not fire one unfurl per message on open) through the same auth-gated, SSRF-gated
// route and per-session cache the rest of the app uses (useSitePreview). A link
// that unfurls to nothing renders no card at all — the raw link in the text is
// still there and still clickable.
import { parsePostLinkArtifact } from '~/utils/community/postLink'

const props = defineProps<{ url: string }>()
const emit = defineEmits<{ 'media-load': [] }>()

const { snapshotFor, resolveSite } = useSitePreview()
const root = ref<HTMLElement | null>(null)

const artifact = computed(() => {
  const snap = snapshotFor(props.url)
  if (!snap || (!snap.title && !snap.thumbnailUrl && !snap.description)) return null
  return parsePostLinkArtifact({ ...snap, kind: 'link', url: snap.url || props.url })
})

let observer: IntersectionObserver | null = null

async function load() {
  await resolveSite(props.url)
  // The card changes the thread's height after layout settled.
  await nextTick()
  if (artifact.value) emit('media-load')
}

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined' || !root.value) {
    void load()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some(e => e.isIntersecting)) return
    observer?.disconnect()
    observer = null
    void load()
  }, { rootMargin: '300px' })
  observer.observe(root.value)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <!-- Always-mounted anchor so the observer has something to watch; collapses to
       nothing until (and unless) the link unfurls. -->
  <div ref="root" :class="artifact ? 'mt-1.5' : ''">
    <!-- Own surface: the bubble behind may be the accent colour, and the card's
         text is written for the page background. -->
    <div
      v-if="artifact"
      class="w-64 max-w-full overflow-hidden rounded-xl bg-default text-left text-default"
      data-testid="chat-link-card"
    >
      <CommunityPostLinkCard :artifact="artifact" />
    </div>
  </div>
</template>
