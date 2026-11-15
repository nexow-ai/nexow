<script setup lang="ts">
// The community door: a post to the feed, free. For a code widget (the widget
// header's community icon, a library row's) it attaches the widget so anyone who
// sees the post can add it; for a starter (website, photo, video, camera) it is the
// preview card. Selling is the other door, the marketplace icon (ShareAssetModal).
// What the post will look like, then Post.
import type { SharePostRequest } from '~/composables/marketplace/useShareHost'
import type { LibraryEntry } from '~/widgets/db'
import { formatUsdc } from '~/marketplace/usdc'
import type { PostLinkArtifact } from '~/utils/community/postLink'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS } from '~/utils/community/postVisibility'
import type { PostArtifact } from '~/types/profileFeed'
import { originFromOwnPost } from '~/marketplace/assetTypes'
import { setLibraryEntryCategory, stampLibraryEntryOrigin, stampWidgetRecordOrigin } from '~/widgets/db'
import type { WidgetMeta } from '~/widgets/db'
import { scannableCode } from '~/widgets/files'
import { normalizeWidgetCategory } from '~/codegen/metaContract'
import { generateMeta, needsDiscoveryMeta } from '~/composables/widgets/useWidgetMeta'
import { bumpWidgetOriginTick } from '~/composables/widgets/useWidgetOriginTick'
import { notify } from '~/utils/notify'
import { appendEmojiPick } from '~/utils/community/emojiPick'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'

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
const { originIsMine } = useShareDialog()
const { myListings } = useMarketplaceAssets()
const { ensureWidgetMeta, setAuthorCategory } = useWidgetMeta()

/**
 * The library copy the post attaches and stamps. A live canvas widget opens this
 * modal BEFORE its copy is written (so the modal appears at once), and hands over
 * the pending write as `entryReady`; a library row hands over the entry itself.
 */
const entry = ref<LibraryEntry | null>(null)
/** A widget post waits for its copy; Post shows as busy until then. */
const preparing = computed(() => props.request?.kind === 'other' && !entry.value)

/**
 * What the author's own listing of this widget sells for, when it is a PAID widget.
 * A feed post installs in one tap, so posting it free gives the posted version away:
 * allowed, but said before Post rather than discovered after.
 */
const paidListing = ref<{ version: number; priceUsdc: number } | null>(null)

async function checkPaidListing(subject: LibraryEntry, request: SharePostRequest) {
  const origin = subject.origin
  if (!origin?.assetId || !originIsMine(origin)) return
  try {
    const rows = await myListings()
    if (props.request !== request) return
    const listing = rows.find((r) => r.assetId === origin.assetId)
      ?? (origin.rootId ? rows.find((r) => r.rootId === origin.rootId) : undefined)
    if (listing && listing.priceUsdc > 0) {
      paidListing.value = { version: listing.version, priceUsdc: listing.priceUsdc }
    }
  }
  catch {
    // No answer is no warning: the post itself is unaffected.
  }
}

/**
 * What the widget version being posted looks like (~/marketplace/versionPicture). It is also
 * the picture the post carries, so the feed's tile is the one shown here.
 */
const picture = computed(() => (props.request?.kind === 'other' ? props.request.picture ?? null : null))
/** Post waits for a picture still being taken, so it ships the one that lands. */
const settlingPicture = ref(false)

/**
 * Where the widget is filed — the category it shows up under in the Community filter
 * rail (and the Marketplace deck if it is ever sold). The author sees it and confirms
 * it here: the model's pick is preselected, one tap changes it, and what is chosen is
 * written back to the widget so the next publish starts from it.
 */
const category = ref<string>('other')
const suggestedCategory = ref<string | null>(null)
const categoryPending = ref(false)
/** The author tapped a chip — a suggestion landing late must not undo that. */
const categoryTouched = ref(false)
/** Discovery fields generated here for a widget that had none (rides on the post). */
const generatedMeta = ref<WidgetMeta | null>(null)

function onCategoryPick(next: string) {
  categoryTouched.value = true
  category.value = next
}

async function seedCategory(subject: LibraryEntry, request: SharePostRequest) {
  const meta = subject.meta
  if (meta?.categoryByAuthor && meta.category) {
    category.value = normalizeWidgetCategory(meta.category)
    return
  }
  if (meta?.category && !needsDiscoveryMeta(meta)) {
    suggestedCategory.value = normalizeWidgetCategory(meta.category)
    if (!categoryTouched.value) category.value = suggestedCategory.value
    return
  }
  // No discovery metadata yet: ask the model now, so the author picks from a real
  // suggestion instead of a silent 'other'.
  categoryPending.value = true
  try {
    const active = subject.versions.find((v) => v.id === subject.activeVersionId) ?? subject.versions[subject.versions.length - 1]
    const fromRecord = request.widgetId ? await ensureWidgetMeta(request.widgetId, subject.title) : null
    const next = fromRecord ?? (active
      ? await generateMeta({ title: subject.title, prompt: active.prompt, code: scannableCode(active) })
      : null)
    if (props.request !== request || !next) return
    generatedMeta.value = next
    suggestedCategory.value = normalizeWidgetCategory(next.category)
    if (!categoryTouched.value) category.value = suggestedCategory.value
  }
  catch {
    // No suggestion: the picker stays on 'other' and the author picks.
  }
  finally {
    if (props.request === request) categoryPending.value = false
  }
}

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
  if (posting.value || settlingPicture.value || !props.request) return false
  if (props.request.kind === 'image') return !!props.request.imageUrl
  // Website / media shares are link-card posts. Enable only once the preview
  // request has settled (success or fallback) so Post cannot fire with a null
  // artifact and insert a plain-text URL instead.
  if (props.request.kind === 'website' || props.request.kind === 'media') {
    return !!props.request.url && !!link.value && !linkLoading.value
  }
  return !!entry.value
})

watch(
  () => [props.open, props.request] as const,
  async ([open, request]) => {
    if (!open || !request) return
    caption.value = ''
    link.value = null
    imageFile.value = null
    entry.value = request.entry ?? null
    paidListing.value = null
    category.value = 'other'
    suggestedCategory.value = null
    categoryPending.value = false
    categoryTouched.value = false
    generatedMeta.value = null
    if (!entry.value && request.entryReady) {
      void request.entryReady.then((ready) => {
        // A reply for a request this modal is no longer showing describes nothing.
        if (props.request !== request) return
        if (ready) {
          entry.value = ready
          if (request.kind === 'other') {
            void checkPaidListing(ready, request)
            void seedCategory(ready, request)
          }
        }
        else if (request.kind === 'other') {
          notify({ level: 'error', title: t('marketplace.publish.failed') })
          emit('update:open', false)
        }
      })
    }
    else if (entry.value && request.kind === 'other') {
      void checkPaidListing(entry.value, request)
      void seedCategory(entry.value, request)
    }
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

function widgetArtifact(thumbnail: string | null): PostArtifact | null {
  const subject = entry.value
  if (!subject) return null
  const meta = needsDiscoveryMeta(subject.meta) && generatedMeta.value ? generatedMeta.value : subject.meta
  return {
    kind: 'widget',
    title: subject.title,
    versions: subject.versions,
    activeVersionId: subject.activeVersionId,
    connectors: [],
    description: meta?.description ?? '',
    category: normalizeWidgetCategory(category.value),
    tags: meta?.tags ?? [],
    ...(thumbnail ? { thumbnail } : {})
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

  let thumbnail: string | null = null
  if (request.kind === 'other' && picture.value) {
    settlingPicture.value = true
    try {
      thumbnail = await picture.value.settled()
    }
    finally {
      settlingPicture.value = false
    }
    if (props.request !== request) return
  }

  const { error, postId } = await publishDirect({
    body: request.kind === 'image' ? (caption.value.trim() || (imageAsLink ? request.imageUrl! : '')) : body,
    files,
    artifact: request.kind === 'other' ? widgetArtifact(thumbnail) : null,
    link: (request.kind === 'website' || request.kind === 'media') ? link.value : imageAsLink
  })
  if (error) {
    notify({ level: 'error', title: t(`community.compose.errors.${error}`) })
    return
  }
  if (postId) {
    // A starter can be posted before its copy is written; stamp the copy once it is.
    const stamped = entry.value ?? (request.entryReady ? await request.entryReady.catch(() => null) : null)
    const origin = originFromOwnPost(
      postId,
      { id: userId.value, username: profile.value?.username ?? '' },
      stamped?.origin
    )
    // The category the author confirmed is theirs now: the next publish of this widget
    // starts from it, and a metadata refresh after a code change keeps it.
    const chosen = request.kind === 'other' ? normalizeWidgetCategory(category.value) : null
    await Promise.all([
      stamped ? stampLibraryEntryOrigin(stamped.id, origin).catch(() => {}) : Promise.resolve(),
      request.widgetId ? stampWidgetRecordOrigin(request.widgetId, origin).catch(() => {}) : Promise.resolve(),
      chosen && stamped ? setLibraryEntryCategory(stamped.id, chosen).catch(() => {}) : Promise.resolve(),
      chosen && request.widgetId ? setAuthorCategory(request.widgetId, chosen).catch(() => {}) : Promise.resolve()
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

        <template v-else-if="request.kind === 'other'">
          <MarketplacePublishThumbnail
            v-if="picture"
            :src="picture.src.value"
            :pending="picture.pending.value"
            :version="picture.version"
            :title="request.title"
            :retakable="picture.canRetake"
            @retake="picture.retake()"
          />
          <div class="flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5">
            <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
            <div class="min-w-0">
              <p class="truncate text-[12px] font-medium text-highlighted">{{ request.title }}</p>
              <p class="text-[11px] text-dimmed">{{ t('community.artifact.widget') }}</p>
            </div>
          </div>
          <WidgetsCategoryPicker
            :model-value="category"
            :suggested="suggestedCategory"
            :pending="categoryPending || preparing"
            :disabled="posting"
            data-testid="share-post-category"
            @update:model-value="onCategoryPick"
          />
        </template>

        <!-- Posting a PAID widget for free gives the posted version away. -->
        <p
          v-if="request.kind === 'other' && paidListing"
          class="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/5 p-2.5 text-[11px] leading-4 text-muted"
        >
          <UIcon name="i-lucide-badge-dollar-sign" class="mt-px size-3.5 shrink-0 text-warning" />
          {{ t('community.sharePost.paidListing', {
            version: paidListing.version,
            price: formatUsdc(paidListing.priceUsdc)
          }) }}
        </p>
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
          :icon="COMMUNITY_ICON"
          color="primary"
          :loading="posting || preparing || settlingPicture"
          :disabled="!canPost"
          @click="onPost"
        />
      </div>
    </template>
  </UiModal>
</template>
