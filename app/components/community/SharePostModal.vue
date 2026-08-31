<script setup lang="ts">
// Community post preview for non-code widgets (website, photo, video, camera).
// Code widgets still go through the marketplace publish dialog; this is the
// other door — what the post will look like, then Post.
import type { SharePostRequest } from '~/composables/marketplace/useShareHost'
import type { PostLinkArtifact } from '~/utils/community/postLink'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS } from '~/utils/community/postVisibility'
import type { PostArtifact } from '~/types/profileFeed'
import { originFromOwnPost } from '~/marketplace/assetTypes'
import { stampLibraryEntryOrigin, stampWidgetRecordOrigin } from '~/widgets/db'
import { bumpWidgetOriginTick } from '~/composables/widgets/useWidgetOriginTick'
import { notify } from '~/utils/notify'
import { appendEmojiPick } from '~/utils/community/emojiPick'

const props = defineProps<{
  open: boolean
  request: SharePostRequest | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })
const { profile, userId } = useAuth()
const { publishDirect, posting, visibility } = useCommunityCompose()

const caption = ref('')
const link = ref<PostLinkArtifact | null>(null)
const linkLoading = ref(false)
const imageFile = ref<File | null>(null)

const authorName = computed(() =>
  profile.value?.display_name || profile.value?.username || t('community.post.unnamed')
)

const visibilityItems = computed(() => POST_VISIBILITIES.map((tier) => ({
  label: t(`community.visibility.${tier}`),
  icon: POST_VISIBILITY_ICONS[tier],
  type: 'checkbox' as const,
  checked: visibility.value === tier,
  onSelect: () => { visibility.value = tier }
})))

const canPost = computed(() => {
  if (posting.value || !props.request) return false
  if (props.request.kind === 'image') return !!props.request.imageUrl
  // Website / media shares are link-card posts. Enable only once the preview
  // request has settled (success or fallback) so Post cannot fire with a null
  // artifact and insert a plain-text URL instead.
  if (props.request.kind === 'website' || props.request.kind === 'media') {
    return !!props.request.url && !!link.value && !linkLoading.value
  }
  return !!props.request.entry
})

watch(
  () => [props.open, props.request] as const,
  async ([open, request]) => {
    if (!open || !request) return
    caption.value = ''
    link.value = null
    imageFile.value = null
    if ((request.kind === 'website' || request.kind === 'media') && request.url) {
      linkLoading.value = true
      try {
        const preview = await $fetch<Omit<PostLinkArtifact, 'kind'>>('/api/boards/resolve-link', {
          method: 'POST',
          body: { url: request.url }
        })
        if (props.request?.url === request.url) {
          link.value = { kind: 'link', ...preview, url: request.url }
        }
      } catch {
        if (props.request?.url === request.url) {
          link.value = { kind: 'link', url: request.url, provider: 'web', title: request.title }
        }
      } finally {
        linkLoading.value = false
      }
    }
  },
  { immediate: true }
)

async function fileFromImageUrl(url: string, title: string): Promise<File | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    const ext = (blob.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '') || 'png'
    const base = title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'image'
    return new File([blob], `${base}.${ext}`, { type: blob.type || 'image/png' })
  } catch {
    return null
  }
}

function widgetArtifact(): PostArtifact | null {
  const entry = props.request?.entry
  if (!entry) return null
  return {
    kind: 'widget',
    title: entry.title,
    versions: entry.versions,
    activeVersionId: entry.activeVersionId,
    connectors: [],
    description: entry.meta?.description ?? '',
    category: entry.meta?.category ?? 'other',
    tags: entry.meta?.tags ?? []
  }
}

async function onPost() {
  const request = props.request
  if (!request || !canPost.value) return
  if ((request.kind === 'website' || request.kind === 'media') && !link.value) return
  const body = caption.value.trim()
    || (request.url ?? '')
    || request.title

  let files: File[] = []
  if (request.kind === 'image' && request.imageUrl) {
    const file = imageFile.value ?? await fileFromImageUrl(request.imageUrl, request.title)
    if (file) {
      imageFile.value = file
      files = [file]
    }
  }

  // Photos hosted on another origin often fail `fetch` (CORS). Fall back to
  // posting the URL as a link so the share still lands instead of erroring empty.
  const imageAsLink = request.kind === 'image' && request.imageUrl && !files.length
    ? { kind: 'link' as const, url: request.imageUrl, provider: 'web', title: request.title }
    : null

  const { error, postId } = await publishDirect({
    body: request.kind === 'image' ? (caption.value.trim() || (imageAsLink ? request.imageUrl! : '')) : body,
    files,
    artifact: request.kind === 'other' ? widgetArtifact() : null,
    link: (request.kind === 'website' || request.kind === 'media') ? link.value : imageAsLink
  })
  if (error) {
    notify({ level: 'error', title: t(`community.compose.errors.${error}`) })
    return
  }
  if (postId) {
    const origin = originFromOwnPost(
      postId,
      { id: userId.value, username: profile.value?.username ?? '' },
      request.entry?.origin
    )
    await Promise.all([
      request.entry ? stampLibraryEntryOrigin(request.entry.id, origin).catch(() => {}) : Promise.resolve(),
      request.widgetId ? stampWidgetRecordOrigin(request.widgetId, origin).catch(() => {}) : Promise.resolve()
    ])
    bumpWidgetOriginTick()
  }
  notify({ level: 'success', title: t('community.sharePost.posted') })
  emit('update:open', false)
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('community.sharePost.title')"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div v-if="request" class="flex flex-col gap-3">
        <div class="flex items-center gap-2">
          <UAvatar :src="profile?.avatar_url ?? undefined" :alt="authorName" size="xs" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-[12px] font-semibold text-highlighted">{{ authorName }}</p>
            <p v-if="profile?.username" class="truncate text-[11px] text-dimmed">@{{ profile.username }}</p>
          </div>
          <UDropdownMenu :items="visibilityItems" :content="{ align: 'end' }">
            <UButton
              :icon="POST_VISIBILITY_ICONS[visibility]"
              :label="t(`community.visibility.${visibility}`)"
              color="neutral"
              variant="soft"
              size="xs"
              trailing-icon="i-lucide-chevron-down"
              :aria-label="t('community.visibility.pickerLabel')"
            />
          </UDropdownMenu>
        </div>

        <div class="flex items-end gap-1.5">
          <AccountMessagesEmojiTrigger
            side="top"
            align="start"
            @select="(value, kind) => { caption = appendEmojiPick(caption, value, kind) }"
          />
          <UTextarea
            v-model="caption"
            :rows="2"
            autoresize
            size="sm"
            class="min-w-0 flex-1"
            :placeholder="t('community.sharePost.captionPlaceholder')"
          />
        </div>

        <p class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('community.sharePost.preview') }}
        </p>

        <img
          v-if="request.kind === 'image' && request.imageUrl"
          :src="request.imageUrl"
          :alt="request.title"
          class="max-h-72 w-full rounded-lg border border-default object-contain bg-elevated/40"
        >

        <div
          v-else-if="(request.kind === 'website' || request.kind === 'media') && linkLoading"
          class="flex items-center gap-2 rounded-lg border border-default p-2.5 text-[11px] text-muted"
        >
          <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
          {{ t('community.sharePost.loadingPreview') }}
        </div>
        <CommunityPostLinkCard
          v-else-if="(request.kind === 'website' || request.kind === 'media') && link"
          :artifact="link"
        />
        <div
          v-else-if="request.kind === 'website' || request.kind === 'media'"
          class="rounded-lg border border-default p-2.5"
        >
          <p class="truncate text-[12px] font-medium text-highlighted">{{ request.title }}</p>
          <p class="truncate text-[11px] text-muted">{{ request.url }}</p>
        </div>

        <div
          v-else-if="request.kind === 'other'"
          class="flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5"
        >
          <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
          <div class="min-w-0">
            <p class="truncate text-[12px] font-medium text-highlighted">{{ request.title }}</p>
            <p class="text-[11px] text-dimmed">{{ t('community.artifact.widget') }}</p>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="soft"
          :disabled="posting"
          @click="emit('update:open', false)"
        />
        <UButton
          :label="t('community.sharePost.post')"
          icon="i-lucide-share-2"
          color="primary"
          :loading="posting"
          :disabled="!canPost"
          @click="onPost"
        />
      </div>
    </template>
  </UiModal>
</template>
