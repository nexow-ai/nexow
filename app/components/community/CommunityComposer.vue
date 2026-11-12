<script setup lang="ts">
// Compact post composer at the top of the Community feed (signed-in only). Mirrors
// the profile composer in AccountPublicProfile but publishes through
// useCommunityCompose and asks the parent to refresh the aggregated feed. Can also
// attach a saved library widget as a shareable artifact — a community share only;
// listing in the marketplace is the library's separate "Publish to marketplace".
import { notify } from '~/utils/notify'
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS } from '~/utils/community/postVisibility'
import { linkArtifactDomain } from '~/utils/community/postLink'
import { linkProviderLabel } from '~/utils/community/linkProviders'
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'
import type { LibraryEntry } from '~/widgets/db'
import { versionFiles, type WidgetFile } from '~/widgets/files'
import { appendEmojiPick, type EmojiPickKind } from '~/utils/community/emojiPick'

const props = withDefaults(defineProps<{
  /** Inside the feed's own spacing (the Feed view's first item): no divider rule. */
  flush?: boolean
}>(), { flush: false })

const emit = defineEmits<{ (e: 'posted'): void }>()

const { t } = useI18n({ useScope: 'global' })
const {
  body, files, artifact, visibility, posting, canPost,
  addFiles, removeFile, attachWidget, updateArtifactMeta, setArtifactThumbnail, metaPending, clearArtifact,
  linkPreview, refreshLinkPreview, dismissLinkPreview, submit
} = useCommunityCompose()
const { library, loadLibrary } = useWidgetLibrary()
const { pictureFor } = useWidgetThumbnails()

const visibilityItems = computed(() => POST_VISIBILITIES.map((tier) => ({
  label: t(`community.visibility.${tier}`),
  icon: POST_VISIBILITY_ICONS[tier],
  type: 'checkbox' as const,
  checked: visibility.value === tier,
  onSelect: () => { visibility.value = tier }
})))

// Discovery-metadata review fields on the attached widget.
const categoryItems: { value: string; label: string }[] = WIDGET_CATEGORIES.map((c) => ({ value: c, label: c }))
function tagListFrom(raw: string): string[] {
  return [...new Set(raw.split(/[,;]/).map((s) => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))].slice(0, 8)
}

const mentions = useMentionSuggestions(body)

// What the draft's link will look like once posted: whose logo it wears, and
// whether readers will be able to play it without leaving the feed.
const linkPreviewLabel = computed(() => {
  const preview = linkPreview.value
  if (!preview) return ''
  return linkProviderLabel(preview.provider, preview.url, preview.siteName) || linkArtifactDomain(preview)
})
const linkPreviewPlayable = computed(() => {
  const preview = linkPreview.value
  return !!preview && !!tryResolveMediaEmbed(preview.url, { fallbackUrl: preview.canonicalUrl ?? null })
})

// Unfurl the draft's first URL into the removable preview card, debounced so we
// don't hit the resolver on every keystroke while an address is being typed.
let linkDebounce: ReturnType<typeof setTimeout> | undefined
watch(body, () => {
  clearTimeout(linkDebounce)
  linkDebounce = setTimeout(() => { void refreshLinkPreview() }, 600)
})
onUnmounted(() => clearTimeout(linkDebounce))

const mediaInput = useTemplateRef<HTMLInputElement>('mediaInput')
// Plain ref, not useTemplateRef: the latter throws under mountSuspended in tests.
const composer = ref<{ vanishAndSubmit: () => void } | null>(null)
const thumbnailStage = ref<{ captureCode: (source: string | readonly WidgetFile[]) => Promise<string | null> } | null>(null)
const attachOpen = ref(false)
const dropActive = ref(false)
const collapsed = ref(true)
let dragDepth = 0

const communityPlaceholders = computed(() => [
  'Share your market insights...',
  'What trading strategies are you using?',
  'Discuss portfolio performance...',
  'Ask the community for advice...'
])

const hasDraft = computed(() => !!body.value.trim() || files.value.length > 0 || !!artifact.value)
const expanded = computed(() => !collapsed.value || hasDraft.value || dropActive.value)

onMounted(() => { void loadLibrary() })

function onMediaPicked(e: Event) {
  const input = e.target as HTMLInputElement
  addFiles(Array.from(input.files ?? []))
  input.value = ''
}

function isMediaFile(file: File): boolean {
  return file.type.startsWith('image/') || file.type.startsWith('video/')
}

function hasFileDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

function onMediaDragEnter(e: DragEvent) {
  if (!hasFileDrag(e)) return
  e.preventDefault()
  dragDepth += 1
  dropActive.value = true
  collapsed.value = false
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}

function onMediaDragOver(e: DragEvent) {
  if (!hasFileDrag(e)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}

function onMediaDragLeave(e: DragEvent) {
  if (!hasFileDrag(e)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dropActive.value = false
}

function onMediaDrop(e: DragEvent) {
  if (!hasFileDrag(e)) return
  e.preventDefault()
  dragDepth = 0
  dropActive.value = false

  const dropped = Array.from(e.dataTransfer?.files ?? [])
  const media = dropped.filter(isMediaFile)
  if (media.length) addFiles(media)
  else if (dropped.length) notify({ level: 'error', title: t('community.compose.errors.unsupported') })
}

function pickWidget(entry: LibraryEntry) {
  attachWidget(entry)
  attachOpen.value = false
  // Best-effort mosaic picture: reuse the library row's own thumbnail when it has
  // one (most do), otherwise stage the widget off-screen just long enough to
  // capture one. Either way the post ships fine even if this never resolves.
  const cached = pictureFor(entry.id)
  if (cached) {
    setArtifactThumbnail(cached, entry.activeVersionId)
    return
  }
  const active = entry.versions.find((v) => v.id === entry.activeVersionId)
  if (active?.code) {
    // The whole tree — a multi-file widget staged from its entry alone never renders.
    void thumbnailStage.value?.captureCode?.(versionFiles(active))?.then((dataUrl) => {
      if (dataUrl) setArtifactThumbnail(dataUrl, entry.activeVersionId)
    })
  }
}

async function publish() {
  const { error } = await submit()
  if (error) {
    notify({ level: 'error', title: t(`community.compose.errors.${error}`) })
    return
  }
  collapsed.value = true
  emit('posted')
}

// Post button routes through the composer so the body dissolves on click, like
// Cmd/Ctrl+Enter does. A media- or widget-only post has no text to dissolve.
function onPickEmoji(value: string, kind: EmojiPickKind = 'emoji') {
  body.value = appendEmojiPick(body.value, value, kind)
}

function onPost() {
  if (body.value.trim()) composer.value?.vanishAndSubmit()
  else void publish()
}

function expandComposer() {
  collapsed.value = false
}

defineExpose({ expand: expandComposer })
</script>

<template>
  <div
    class="@container/compose relative shrink-0"
    :class="props.flush ? 'p-0' : 'border-b border-default p-2.5'"
    @dragenter="onMediaDragEnter"
    @dragover="onMediaDragOver"
    @dragleave="onMediaDragLeave"
    @drop="onMediaDrop"
  >
    <div
      v-if="dropActive"
      class="pointer-events-none absolute inset-1 z-10 flex items-center justify-center rounded-lg border border-dashed border-primary bg-primary/10 text-xs font-medium text-primary"
    >
      {{ $t('community.compose.dropMedia') }}
    </div>

    <WidgetsThumbnailStage ref="thumbnailStage" />

    <button
      v-if="!expanded"
      type="button"
      class="flex h-11 w-full items-center gap-2 rounded-full border border-default bg-default px-3 text-left text-sm text-muted transition-colors hover:border-accented hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      @click="expandComposer"
    >
      <UIcon name="i-lucide-pencil-line" class="size-4 shrink-0 text-dimmed" />
      <span class="min-w-0 flex-1 truncate">{{ $t('community.compose.placeholder') }}</span>
      <UIcon name="i-lucide-send" class="size-4 shrink-0 text-primary" />
    </button>

    <!-- keydown.capture: the suggestion list steals ↑/↓/Enter/Tab/Esc before the
         textarea sees them, so Enter picks the highlighted mention instead of
         inserting a newline. -->
    <div v-else @keydown.capture="mentions.handleKeydown($event)">
      <CommunityMentionSuggestions
        v-if="mentions.open.value"
        :suggestions="mentions.suggestions.value"
        :highlighted="mentions.highlighted.value"
        @pick="mentions.apply"
      />
      <CommonPlaceholdersAndVanishInput
        ref="composer"
        v-model="body"
        :placeholders="communityPlaceholders"
        multiline
        :rows="2"
        :disabled="posting"
        @vanish="publish"
      />
      <CommunityMentionChips
        v-if="mentions.mentionedProfiles.value.length"
        :profiles="mentions.mentionedProfiles.value"
      />
    </div>

    <div v-if="files.length" class="mt-2 flex flex-wrap gap-1.5">
      <button
        v-for="(file, index) in files"
        :key="`${file.name}-${index}`"
        type="button"
        class="flex max-w-full items-center gap-1 rounded-full border border-default bg-default px-2 py-1 text-[11px] text-muted"
        @click="removeFile(index)"
      >
        <UIcon :name="file.type.startsWith('video/') ? 'i-lucide-video' : 'i-lucide-image'" class="size-3" />
        <span class="max-w-32 truncate">{{ file.name }}</span>
        <UIcon name="i-lucide-x" class="size-3" />
      </button>
    </div>

    <!-- Link preview (WhatsApp-style): what the shared URL will look like, with
         an X to post the text without the card. Hidden once a widget is attached
         — the widget artifact outranks it at publish time. -->
    <div
      v-if="linkPreview && !artifact"
      class="mt-2 flex items-stretch gap-2 overflow-hidden rounded-lg border border-default bg-elevated/40"
    >
      <img
        v-if="linkPreview.thumbnailUrl"
        :src="linkPreview.thumbnailUrl"
        alt=""
        class="h-16 w-16 shrink-0 object-cover"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
      <div class="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-1.5" :class="linkPreview.thumbnailUrl ? '' : 'pl-2.5'">
        <p class="truncate text-xs font-medium text-highlighted">
          {{ linkPreview.title || linkPreview.url }}
        </p>
        <p v-if="linkPreview.description" class="line-clamp-1 text-[11px] text-muted">
          {{ linkPreview.description }}
        </p>
        <!-- The source, with its logo — the same mark the published post wears. -->
        <p class="flex items-center gap-1 truncate text-[10px] uppercase tracking-wide text-dimmed">
          <CommunityLinkProviderLogo :provider="linkPreview.provider" :icon-url="linkPreview.iconUrl" size="xs" />
          <span class="truncate">{{ linkPreviewLabel }}</span>
          <span v-if="linkPreviewPlayable" class="flex shrink-0 items-center gap-0.5 text-primary">
            <UIcon name="i-lucide-play" class="size-2.5" />{{ $t('community.link.playsInPost') }}
          </span>
        </p>
      </div>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="3xs"
        square
        class="m-1 shrink-0 self-start"
        :aria-label="$t('community.compose.removeLinkPreview')"
        @click="dismissLinkPreview"
      />
    </div>

    <div
      v-if="artifact"
      class="mt-2 rounded-lg border border-primary/40 bg-primary/5 px-2 py-1.5"
    >
      <div class="flex items-center gap-2">
        <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
        <span class="min-w-0 flex-1 truncate text-xs text-highlighted">{{ artifact.title }}</span>
        <span class="shrink-0 text-[10px] uppercase tracking-wide text-dimmed">{{ $t('community.artifact.widget') }}</span>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="$t('community.compose.removeWidget')"
          @click="clearArtifact"
        />
      </div>
      <!-- Discovery metadata review: AI-prefilled, author-editable before the
           post ships. What's saved here is what post search and the feed card
           will show. -->
      <div class="mt-1.5 flex flex-col gap-1.5">
        <div v-if="metaPending" class="flex items-center gap-1.5 text-[11px] text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />
          {{ $t('community.compose.metaGenerating') }}
        </div>
        <template v-else>
          <UTextarea
            :model-value="artifact.description ?? ''"
            :rows="2"
            autoresize
            size="xs"
            :placeholder="$t('community.compose.metaDescription')"
            @update:model-value="updateArtifactMeta({ description: $event })"
          />
          <div class="flex items-center gap-1.5">
            <USelect
              :model-value="artifact.category || 'other'"
              :items="categoryItems"
              value-key="value"
              size="xs"
              class="w-32 shrink-0"
              :aria-label="$t('community.compose.metaCategory')"
              @update:model-value="updateArtifactMeta({ category: $event })"
            />
            <UInput
              :model-value="(artifact.tags ?? []).join(', ')"
              size="xs"
              class="min-w-0 flex-1"
              :placeholder="$t('community.compose.metaTags')"
              @update:model-value="updateArtifactMeta({ tags: tagListFrom($event) })"
            />
          </div>
        </template>
      </div>
    </div>

    <div class="mt-1.5 flex items-center justify-between gap-2">
      <div class="flex min-w-0 flex-1 items-center gap-1">
        <input ref="mediaInput" type="file" accept="image/*,video/*" multiple class="hidden" @change="onMediaPicked">
        <AccountMessagesEmojiTrigger
          side="top"
          align="start"
          @select="onPickEmoji"
        />
        <UButton
          icon="i-lucide-paperclip"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('community.compose.addMedia')"
          @click="mediaInput?.click()"
        />
        <UPopover v-model:open="attachOpen" :content="{ side: 'bottom', align: 'start' }">
          <UButton
            icon="i-lucide-box"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('community.compose.attachWidget')"
          />
          <template #content>
            <div class="max-h-64 w-56 overflow-y-auto p-1">
              <p v-if="!library.length" class="p-3 text-center text-xs text-dimmed">
                {{ $t('community.compose.noWidgets') }}
              </p>
              <button
                v-for="entry in library"
                :key="entry.id"
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default hover:bg-elevated"
                @click="pickWidget(entry)"
              >
                <UIcon name="i-lucide-box" class="size-4 shrink-0 text-dimmed" />
                <span class="truncate">{{ entry.title }}</span>
              </button>
            </div>
          </template>
        </UPopover>
        <!-- Audience for this post; pre-set from Account → Privacy's default. -->
        <UDropdownMenu :items="visibilityItems" :content="{ align: 'start' }">
          <!-- The audience name is the only elastic thing on this row: below a
               ~288px composer it steps aside entirely (its icon already says
               public / friends / private) so Post keeps its full size. -->
          <UButton
            :icon="POST_VISIBILITY_ICONS[visibility]"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-chevron-down"
            class="min-w-0"
            :aria-label="$t('community.visibility.pickerLabel')"
          >
            <span class="hidden truncate @2xs/compose:block">
              {{ $t(`community.visibility.${visibility}`) }}
            </span>
          </UButton>
        </UDropdownMenu>
      </div>
      <UButton
        icon="i-lucide-send"
        color="primary"
        size="xs"
        class="shrink-0"
        :disabled="!canPost"
        :loading="posting"
        @click="onPost"
      >
        <span class="flex items-center gap-1.5">
          {{ $t('community.compose.post') }}
          <!-- Same Cmd/Ctrl+Enter the vanish input listens for. Hidden on the
               narrowest composer so Post keeps its full size (the audience
               label already yields that space). -->
          <span
            v-if="!posting"
            class="hidden items-center gap-0.5 opacity-75 @2xs/compose:inline-flex"
          >
            <UKbd value="ctrl" size="sm" />
            <UKbd value="enter" size="sm" />
          </span>
        </span>
      </UButton>
    </div>
  </div>
</template>
