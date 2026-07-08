<script setup lang="ts">
// Compact post composer at the top of the Community feed (signed-in only). Mirrors
// the profile composer in AccountPublicProfile but publishes through
// useCommunityCompose and asks the parent to refresh the aggregated feed.
import { notify } from '~/utils/notify'

const emit = defineEmits<{ (e: 'posted'): void }>()

const { t } = useI18n()
const { body, files, posting, canPost, addFiles, removeFile, submit } = useCommunityCompose()

const mediaInput = useTemplateRef<HTMLInputElement>('mediaInput')

function onMediaPicked(e: Event) {
  const input = e.target as HTMLInputElement
  addFiles(Array.from(input.files ?? []))
  input.value = ''
}

async function publish() {
  const { error } = await submit()
  if (error) {
    notify({ level: 'error', title: t(`community.compose.errors.${error}`) })
    return
  }
  emit('posted')
}
</script>

<template>
  <div class="shrink-0 border-b border-default p-2.5">
    <UTextarea
      v-model="body"
      :rows="2"
      autoresize
      :placeholder="$t('community.compose.placeholder')"
      variant="none"
      class="w-full"
      :maxrows="8"
    />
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
    <div class="mt-1.5 flex items-center justify-between gap-2">
      <input ref="mediaInput" type="file" accept="image/*,video/*" multiple class="hidden" @change="onMediaPicked">
      <UButton
        icon="i-lucide-paperclip"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="$t('community.compose.addMedia')"
        @click="mediaInput?.click()"
      />
      <UButton
        icon="i-lucide-send"
        :label="$t('community.compose.post')"
        color="primary"
        size="xs"
        :disabled="!canPost"
        :loading="posting"
        @click="publish"
      />
    </div>
  </div>
</template>
