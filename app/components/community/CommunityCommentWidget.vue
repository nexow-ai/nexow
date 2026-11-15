<script setup lang="ts">
// A widget a comment answered with (profile_post_comments.artifact, 0174): the
// same sanitized artifact a widget post carries, drawn as a compact card — its
// picture, its title, a live run on demand, and the post card's two imports
// (save to the library, fork into the workspace).
//
// The artifact is already on screen and already sanitized at rest, so the
// imports copy it as it is; there is no listing behind a comment, so nothing
// is priced and nothing goes through the install RPC.
import { notify } from '~/utils/notify'
import { saveToLibrary } from '~/widgets/db'
import { libraryInputFromArtifact, parseWidgetArtifact } from '~/utils/community/widgetArtifact'

const props = defineProps<{
  commentId: string
  artifact: unknown
  authorId: string
  authorUsername?: string | null
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { deployWidgetArtifact } = useDashboards()

const widget = computed(() => parseWidgetArtifact(props.artifact))
const thumbnail = computed(() => {
  const raw = widget.value?.thumbnail
  return typeof raw === 'string' && (raw.startsWith('https://') || raw.startsWith('data:image/')) ? raw : null
})

const running = ref(false)
const adding = ref(false)
const added = ref(false)
const deploying = ref(false)

function requireSignIn(): boolean {
  if (auth.userId.value) return true
  notify({ level: 'info', title: t('community.comments.errors.notSignedIn') })
  return false
}

async function addToLibrary() {
  if (!widget.value || added.value || adding.value || !requireSignIn()) return
  adding.value = true
  try {
    await saveToLibrary(libraryInputFromArtifact(widget.value))
    added.value = true
    notify({ level: 'success', title: t('community.artifact.added') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    adding.value = false
  }
}

async function addToCanvas() {
  if (!widget.value || deploying.value || !requireSignIn()) return
  deploying.value = true
  try {
    await deployWidgetArtifact(libraryInputFromArtifact(widget.value), undefined, {
      source: 'community',
      at: Date.now(),
      authorId: props.authorId,
      ...(props.authorUsername ? { authorUsername: props.authorUsername } : {})
    })
    notify({ level: 'success', title: t('community.artifact.deployed') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.deployFailed') })
  } finally {
    deploying.value = false
  }
}
</script>

<template>
  <div
    v-if="widget"
    class="comment-widget mt-1.5 overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40"
    data-testid="comment-widget"
  >
    <!-- Running: the widget on a phone-shaped (9:16) stage, like every widget card. -->
    <div v-if="running" class="aspect-[9/16] w-full max-w-[min(100%,22vh)]">
      <CommunityWidgetPreview :post-id="`comment:${commentId}`" :artifact="widget" compact eager class="size-full" />
    </div>
    <div class="flex items-center gap-2 p-2">
      <img
        v-if="thumbnail && !running"
        :src="thumbnail"
        alt=""
        class="h-12 w-7 shrink-0 rounded-md object-cover"
      >
      <span v-else-if="!running" class="flex h-12 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10">
        <UIcon name="i-lucide-box" class="size-4 text-primary" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="truncate text-xs font-semibold text-highlighted">{{ widget.title }}</p>
        <p class="text-[10px] text-dimmed">{{ t('community.artifact.widget') }}</p>
      </div>
      <UButton
        :label="running ? t('community.comments.widget.stop') : t('community.comments.widget.run')"
        :icon="running ? 'i-lucide-square' : 'i-lucide-play'"
        color="neutral"
        variant="soft"
        size="xs"
        @click="running = !running"
      />
      <UButton
        :label="added ? t('community.artifact.addedShort') : t('community.artifact.add')"
        icon="i-lucide-bookmark"
        color="neutral"
        variant="ghost"
        size="xs"
        :loading="adding"
        :disabled="added"
        @click="addToLibrary"
      />
      <UButton
        :label="t('community.artifact.addToCanvas')"
        icon="i-lucide-git-fork"
        color="primary"
        variant="soft"
        size="xs"
        :loading="deploying"
        @click="addToCanvas"
      />
    </div>
  </div>
</template>
