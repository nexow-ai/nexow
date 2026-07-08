<script setup lang="ts">
// Inline flat comment thread under a post. Reading is public; adding is auth-gated
// (a signed-out send opens the auth modal). Owners can delete their own comments.
import { notify } from '~/utils/notify'
import type { CommunityComment } from '~/types/profileFeed'

const props = defineProps<{ postId: string }>()

const { t } = useI18n()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { comments, loading, posting, load, add, remove, startRealtime } = useCommunityComments(props.postId)

const draft = ref('')

onMounted(() => {
  void load()
  startRealtime()
})

function authorName(comment: CommunityComment): string {
  return comment.author?.display_name || comment.author?.username || t('community.post.unnamed')
}

function relativeTime(value: string): string {
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('community.time.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  return new Date(then).toLocaleDateString()
}

async function send() {
  if (!auth.userId.value) return openAuth('email')
  const { error } = await add(draft.value)
  if (error) {
    if (error !== 'empty') notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
    return
  }
  draft.value = ''
}

async function onDelete(comment: CommunityComment) {
  const { error } = await remove(comment)
  if (error) notify({ level: 'error', title: t('community.comments.errors.failed') })
}
</script>

<template>
  <div class="mt-2 border-t border-default pt-2">
    <div v-if="loading && !comments.length" class="flex justify-center py-3">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
    </div>

    <ul v-else-if="comments.length" class="flex flex-col gap-2.5">
      <li v-for="comment in comments" :key="comment.id" class="flex items-start gap-2">
        <UAvatar :src="comment.author?.avatar_url ?? undefined" :alt="authorName(comment)" size="2xs" class="mt-0.5 shrink-0" />
        <div class="min-w-0 flex-1">
          <p class="flex items-baseline gap-1.5">
            <span class="truncate text-xs font-medium text-highlighted">{{ authorName(comment) }}</span>
            <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(comment.created_at) }}</span>
          </p>
          <p class="whitespace-pre-wrap break-words text-xs leading-5 text-default">{{ comment.body }}</p>
        </div>
        <UButton
          v-if="auth.userId.value === comment.profile_id"
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="$t('community.comments.delete')"
          @click="onDelete(comment)"
        />
      </li>
    </ul>

    <p v-else class="py-1 text-center text-[11px] text-dimmed">{{ $t('community.comments.empty') }}</p>

    <div class="mt-2 flex items-center gap-1.5">
      <UInput
        v-model="draft"
        size="xs"
        class="flex-1"
        :placeholder="$t('community.comments.placeholder')"
        :disabled="posting"
        @keydown.enter="send"
      />
      <UButton
        icon="i-lucide-send"
        color="primary"
        variant="ghost"
        size="xs"
        square
        :loading="posting"
        :aria-label="$t('community.comments.add')"
        @click="send"
      />
    </div>
  </div>
</template>
