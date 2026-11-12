<script setup lang="ts">
// "5 new posts" — floats at the top of the feed when posts arrive while you're
// reading further down (or looking at the mosaic), with the faces of who posted.
// Tapping it reveals them; nothing is fetched until then.
import { useAuthorDirectory } from '~/composables/community/useAuthorDirectory'
import { pendingAuthors, type PendingPost } from '~/utils/community/liveActivity'

const props = defineProps<{
  pending: PendingPost[]
}>()

const emit = defineEmits<{ reveal: [] }>()

const { t } = useI18n({ useScope: 'global' })
const directory = useAuthorDirectory()

const faces = computed(() => pendingAuthors(props.pending, 3))
watch(faces, (ids) => {
  if (ids.length) void directory.resolve(ids)
}, { immediate: true })
</script>

<template>
  <Transition name="new-posts-pill">
    <div
      v-if="pending.length"
      class="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center"
    >
      <button
        type="button"
        class="pointer-events-auto flex items-center gap-2 rounded-full bg-primary py-1 pl-1 pr-3 text-xs font-semibold text-inverted shadow-lg shadow-primary/30 ring-1 ring-white/20 transition-transform hover:scale-[1.03] active:scale-95"
        @click="emit('reveal')"
      >
        <span class="flex -space-x-1.5">
          <UAvatar
            v-for="id in faces"
            :key="id"
            :src="directory.profile(id)?.avatar_url ?? undefined"
            :alt="directory.profile(id)?.display_name || directory.profile(id)?.username || ''"
            size="2xs"
            class="ring-2 ring-primary"
          />
        </span>
        <UIcon name="i-lucide-arrow-up" class="size-3.5" />
        <span>{{ t('community.pulse.newPosts', { n: pending.length }, pending.length) }}</span>
      </button>
    </div>
  </Transition>
</template>

<style scoped>
.new-posts-pill-enter-active {
  transition: opacity 220ms ease, transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.new-posts-pill-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}

.new-posts-pill-enter-from,
.new-posts-pill-leave-to {
  opacity: 0;
  transform: translateY(-12px) scale(0.9);
}

@media (prefers-reduced-motion: reduce) {
  .new-posts-pill-enter-active,
  .new-posts-pill-leave-active {
    transition: opacity 120ms linear;
  }

  .new-posts-pill-enter-from,
  .new-posts-pill-leave-to {
    transform: none;
  }
}
</style>
