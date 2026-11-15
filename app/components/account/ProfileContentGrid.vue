<script setup lang="ts">
import { useProfileContent, type ProfileContentKind, type ProfileContentPost } from '~/composables/account/useProfileContent'
import type { ProfileFeedMedia } from '~/types/profileFeed'
const props = defineProps<{ profileId: string; kind: ProfileContentKind }>()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const collection = useProfileContent(() => props.profileId, () => props.kind)
const tiles = computed(() => collection.page.value.posts.flatMap(post => props.kind === 'widgets'
  ? [{ id: post.id, post, media: null as ProfileFeedMedia | null }]
  : post.media.filter(m => m.media_type === (props.kind === 'photos' ? 'image' : 'video')).map(media => ({ id: media.id, post, media }))))
const sentinel = ref<HTMLElement | null>(null)
const media = ref<ProfileFeedMedia[]>([])
const mediaIndex = ref(0)
const mediaPost = ref<string | null>(null)
const postId = ref<string | null>(null)
const opening = ref(false)
const failed = ref(false)
let epoch = 0
function closeMedia() { mediaPost.value = null; media.value = [] }
watch([() => auth.userId.value, () => props.profileId, () => props.kind], () => { epoch++; closeMedia(); postId.value = null; opening.value = false })
async function open(post: ProfileContentPost, selected: ProfileFeedMedia | null) {
  const run = ++epoch
  opening.value = true; failed.value = false
  try {
    // Revalidate visibility and load the current carousel through the viewer's
    // RLS before exposing a cached URL or opening a runtime.
    const visible = await collection.visiblePost(post.id)
    if (run !== epoch) return
    if (!visible) { await collection.load(); throw new Error('Unavailable') }
    if (!selected) { postId.value = post.id; return }
    const next = visible.media
    const index = next.findIndex(m => m.id === selected.id)
    if (index < 0) throw new Error('Unavailable')
    media.value = next; mediaIndex.value = index; mediaPost.value = post.id
  } catch { if (run === epoch) failed.value = true }
  finally { if (run === epoch) opening.value = false }
}
function showPost() { postId.value = mediaPost.value; closeMedia() }
let observer: IntersectionObserver | undefined
onMounted(() => {
  void collection.revalidate()
  document.addEventListener('visibilitychange', onVisibility)
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) void collection.load(true) }, { rootMargin: '300px' })
  watch(sentinel, (next, old) => { if (old) observer?.unobserve(old); if (next) observer?.observe(next) }, { immediate: true })
})
function onVisibility() { if (document.visibilityState === 'visible') void collection.revalidate() }
onBeforeUnmount(() => { epoch++; observer?.disconnect(); document.removeEventListener('visibilitychange', onVisibility) })
</script>
<template>
  <section class="flex flex-col gap-3 p-3" :aria-label="t('community.profileContent.' + kind)">
    <p v-if="kind === 'widgets'" class="text-xs text-muted">{{ t('community.profileContent.publishedHint') }}</p>
    <p v-if="failed" role="alert" class="text-sm text-error">{{ t('community.profileContent.unavailable') }}</p>
    <p v-if="opening" role="status" class="text-xs text-muted">{{ t('community.profileContent.opening') }}</p>
    <div v-if="collection.loading.value && !tiles.length" role="status" class="grid grid-cols-3 gap-2"><USkeleton v-for="n in 9" :key="n" class="aspect-square rounded-xl" /></div>
    <div v-else-if="tiles.length" class="grid grid-cols-3 gap-2 sm:grid-cols-4">
      <button v-for="tile in tiles" :key="tile.id" type="button" class="group relative aspect-square overflow-hidden rounded-xl border border-default bg-muted/30 text-left focus-visible:ring-2 focus-visible:ring-primary" :aria-label="tile.post.artifact?.title || t('community.profileContent.openMedia')" :disabled="opening" @click="open(tile.post, tile.media)">
        <img v-if="tile.media?.media_type === 'image' || (!tile.media && tile.post.artifact?.thumbnail)" :src="tile.media?.url || tile.post.artifact?.thumbnail" alt="" loading="lazy" decoding="async" class="size-full object-cover transition-transform group-hover:scale-105">
        <div v-else class="flex size-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-primary/15 to-muted/30 p-3"><UIcon :name="tile.media ? 'i-lucide-play' : 'i-lucide-box'" class="size-8 shrink-0 text-primary" /><p v-if="tile.media && tile.post.body" class="line-clamp-3 text-xs text-muted">{{ tile.post.body }}</p></div>
        <AccountProfileVideoPoster v-if="tile.media?.media_type === 'video'" :url="tile.media.url" />
        <span v-if="tile.media?.media_type === 'video'" class="absolute bottom-2 left-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-1 text-xs text-white"><UIcon name="i-lucide-play" class="size-3" />{{ t('community.profileContent.videos') }}</span>
        <span v-if="tile.post.media.length > 1" class="absolute right-2 top-2 rounded bg-black/60 px-1.5 text-xs text-white">{{ tile.post.media.length }}</span>
        <span v-if="!tile.media" class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-2 pt-6 text-xs font-medium text-white">{{ tile.post.artifact?.title || t('community.profileContent.widgets') }}</span>
      </button>
    </div>
    <p v-else-if="!collection.page.value.error" class="py-12 text-center text-sm text-muted">{{ t('community.profileContent.empty') }}</p>
    <div v-if="collection.page.value.error" role="alert" class="flex flex-col items-center gap-2 py-4"><p class="text-sm text-muted">{{ t('community.profileContent.failed') }}</p><UButton :label="t('community.profileContent.retry')" size="sm" variant="soft" @click="collection.load()" /></div>
    <div ref="sentinel" class="h-px" />
    <UButton v-if="collection.page.value.next" class="self-center" :loading="collection.loading.value" :label="t('community.profileContent.loadMore')" size="sm" variant="ghost" @click="collection.load(true)" />
    <CommunityMediaLightbox v-if="mediaPost" v-model="mediaIndex" :media="media" show-post @show-post="showPost" @close="closeMedia" />
    <CommunityPostModal v-model:post-id="postId" />
  </section>
</template>
