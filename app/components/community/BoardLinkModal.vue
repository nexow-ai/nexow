<script setup lang="ts">
// "Add link" from the board's own toolbar — the in-app twin of /share. Same
// endpoint, same write path; this one exists because on desktop the share sheet
// is not where links come from. Paste, and the tile resolves itself.
import { notify } from '~/utils/notify'
import { firstUrlIn } from '~/utils/community/boardLink'
import type { BoardLinkMeta, ProfileBoard } from '~/types/boards'

const props = defineProps<{ board: ProfileBoard }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const boardsStore = useProfileBoards()

const draft = ref('')
const saving = ref(false)

watch(open, (isOpen) => {
  if (!isOpen) draft.value = ''
})

async function resolvePreview(url: string): Promise<BoardLinkMeta | null> {
  try {
    const { url: _resolved, ...meta } = await $fetch<BoardLinkMeta & { url: string }>('/api/boards/resolve-link', {
      method: 'POST',
      body: { url }
    })
    return meta
  } catch {
    // The preview is a nicety — a page that blocks unfurlers still gets saved.
    return null
  }
}

async function save() {
  if (saving.value) return
  const url = firstUrlIn(draft.value)
  if (!url) {
    notify({ level: 'error', title: t('community.saveLink.pasteInvalid') })
    return
  }
  saving.value = true
  const meta = await resolvePreview(url)
  const { error } = await boardsStore.addLinkItem(props.board.id, url, meta)
  saving.value = false

  if (error === 'notSignedIn') return
  if (error === 'alreadySaved') {
    notify({ level: 'info', title: t('community.saveLink.alreadySaved', { board: props.board.title }) })
    open.value = false
    return
  }
  if (error) {
    notify({ level: 'error', title: t('community.saveLink.saveFailed') })
    return
  }
  notify({ level: 'success', title: t('community.saveLink.saved', { board: props.board.title }) })
  open.value = false
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.boards.addLinkTitle')">
    <template #body>
      <div class="flex flex-col gap-3">
        <p class="text-xs text-muted">{{ t('community.saveLink.pasteHint') }}</p>
        <div class="flex items-center gap-1.5">
          <UInput
            v-model="draft"
            class="flex-1"
            type="url"
            inputmode="url"
            autofocus
            :placeholder="t('community.saveLink.pastePlaceholder')"
            :disabled="saving"
            @keydown.enter.prevent="save"
          />
          <UButton
            color="primary"
            icon="i-lucide-bookmark-plus"
            :loading="saving"
            :disabled="!draft.trim()"
            :label="t('community.boards.addLinkSubmit')"
            @click="save"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>
