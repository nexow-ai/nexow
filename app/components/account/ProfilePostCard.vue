<script setup lang="ts">
import { notify } from '~/utils/notify'
import { countryFlagEmoji } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import type { ProfileFeedMedia, ProfileFeedPost } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  post: ProfileFeedPost
  authorName: string
  authorUsername?: string | null
  authorAvatar?: string | null
  authorCountryCode?: string | null
  authorAccentColor?: string | null
  editable?: boolean
}>(), {
  authorUsername: null,
  authorAvatar: null,
  authorCountryCode: null,
  authorAccentColor: null,
  editable: false
})

const emit = defineEmits<{
  delete: []
  pin: [pinned: boolean]
}>()

const { t } = useI18n()
const { updatePostBody } = usePostEdit()

const editing = ref(false)
const draft = ref('')
const saving = ref(false)

const isPinned = computed(() => !!props.post.pinned_at)
const authorCountryEmoji = computed(() => countryFlagEmoji(props.authorCountryCode))
const authorAccentStyle = computed(() => profileAccentRingStyle(props.authorAccentColor))

function formatTime(value: string): string {
  return new Date(value).toLocaleString()
}

function startEdit() {
  editing.value = true
  draft.value = props.post.body ?? ''
}

function cancelEdit() {
  editing.value = false
  draft.value = ''
}

async function saveEdit() {
  saving.value = true
  const { error } = await updatePostBody({
    id: props.post.id,
    createdAt: props.post.created_at,
    body: draft.value
  })
  saving.value = false
  if (error) {
    notify({ level: 'error', title: t(`community.post.editErrors.${error}`) })
    if (error === 'expired') editing.value = false
    return
  }
  props.post.body = draft.value.trim() || null
  editing.value = false
}

function mediaAlt(item: ProfileFeedMedia, index: number): string {
  return `${props.authorName} media ${index + 1}: ${item.media_type}`
}
</script>

<template>
  <article
    class="rounded-xl border bg-elevated/25 p-3"
    :class="isPinned ? 'border-primary/40 bg-primary/5' : 'border-default'"
  >
    <div
      v-if="isPinned"
      class="mb-2 flex items-center gap-1 text-[11px] font-medium text-primary"
    >
      <UIcon name="i-lucide-pin" class="size-3" />
      <span>{{ $t('account.profile.feed.pinned') }}</span>
    </div>

    <div class="mb-2 flex items-start justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2">
        <UAvatar
          :src="authorAvatar ?? undefined"
          :alt="authorName"
          size="sm"
          class="rounded-full"
          :style="authorAccentStyle"
        />
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-1">
            <p class="truncate text-sm font-medium text-highlighted">{{ authorName }}</p>
            <span class="shrink-0 text-xs leading-none">{{ authorCountryEmoji }}</span>
          </div>
          <p class="flex min-w-0 items-center gap-1 text-[11px] text-dimmed">
            <span
              v-if="authorAccentColor"
              class="size-2 shrink-0 rounded-full"
              :style="{ backgroundColor: authorAccentColor }"
            />
            <span v-if="authorUsername">@{{ authorUsername }} · </span>{{ formatTime(post.created_at) }}
          </p>
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <UButton
          v-if="editable"
          :icon="isPinned ? 'i-lucide-pin-off' : 'i-lucide-pin'"
          :color="isPinned ? 'primary' : 'neutral'"
          variant="ghost"
          size="3xs"
          square
          :aria-label="isPinned ? $t('account.profile.feed.unpin') : $t('account.profile.feed.pin')"
          @click="emit('pin', !isPinned)"
        />
        <CommunityPostEditButton
          v-if="editable"
          :created-at="post.created_at"
          @click="startEdit"
        />
        <UButton
          v-if="editable"
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="3xs"
          square
          :aria-label="$t('account.profile.feed.delete')"
          @click="emit('delete')"
        />
      </div>
    </div>

    <CommunityPostEditForm
      v-if="editable && editing"
      v-model="draft"
      :saving="saving"
      @save="saveEdit"
      @cancel="cancelEdit"
    />
    <p v-else-if="post.body" class="whitespace-pre-wrap text-sm leading-6 text-default">{{ post.body }}</p>

    <div
      v-if="post.media.length"
      class="mt-3 flex snap-x gap-2 overflow-x-auto pb-1"
      :class="post.media.length === 1 ? '' : 'scroll-px-1'"
    >
      <figure
        v-for="(item, index) in post.media"
        :key="item.id"
        class="min-w-full snap-start overflow-hidden rounded-lg border border-default bg-default"
        :class="post.media.length === 1 ? '' : 'sm:min-w-[82%]'"
      >
        <img
          v-if="item.media_type === 'image'"
          :src="item.url"
          :alt="mediaAlt(item, index)"
          class="max-h-[520px] w-full object-cover"
          loading="lazy"
        >
        <video
          v-else
          :src="item.url"
          class="max-h-[520px] w-full bg-black"
          controls
          playsinline
        />
      </figure>
    </div>
  </article>
</template>
