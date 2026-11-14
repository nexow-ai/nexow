<script setup lang="ts">
// "New post": the Community composer in a dialog. Discover is a visual surface now
// (Mosaic + TikTok-style reels), so the composer no longer sits at the top of a
// timeline — the toolbar's New post button, the floating pen and every "send this to
// a new post" action (screenshot, recording, widget image, room cover) open it here.
// The draft itself is shared app-wide (useCommunityCompose), so closing the dialog
// keeps it and reopening picks up where the author left off.
const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{ posted: [] }>()

const { t } = useI18n({ useScope: 'global' })

function onPosted() {
  emit('posted')
  open.value = false
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('community.toolbar.newPost')"
    :ui="{ content: 'sm:max-w-lg' }"
  >
    <template #body>
      <CommunityComposer flush start-expanded @posted="onPosted" />
    </template>
  </UiModal>
</template>
