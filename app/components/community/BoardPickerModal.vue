<script setup lang="ts">
// The "Save to board" modal: lists the viewer's boards (plus inline create)
// and pins the requested post to the picked one. Mounted once per feed surface
// (CommunityPanel, /community); driven by useBoardPicker requests.
import { notify } from '~/utils/notify'
import type { ProfileBoard } from '~/types/boards'

const { t } = useI18n({ useScope: 'global' })
const { boardPickerRequest, clearBoardPickerRequest } = useBoardPicker()
const boardsStore = useProfileBoards()

const open = ref(false)
const postId = ref<string | null>(null)
const saving = ref(false)
const newTitle = ref('')
const creating = ref(false)

watch(boardPickerRequest, (request) => {
  if (!request) return
  postId.value = request.postId
  open.value = true
  void boardsStore.loadOwnBoards()
})

watch(open, (isOpen) => {
  if (!isOpen) {
    postId.value = null
    newTitle.value = ''
    clearBoardPickerRequest()
  }
})

async function pinTo(board: ProfileBoard) {
  const target = postId.value
  if (!target || saving.value) return
  saving.value = true
  const { error } = await boardsStore.pinPost(board.id, target)
  saving.value = false
  if (error === 'alreadyPinned') {
    notify({ level: 'info', title: t('community.boards.alreadySaved', { board: board.title }) })
    open.value = false
    return
  }
  if (error === 'notSignedIn') return
  if (error) {
    notify({ level: 'error', title: t('community.boards.saveFailed') })
    return
  }
  notify({ level: 'success', title: t('community.boards.saved', { board: board.title }) })
  open.value = false
}

async function createAndPin() {
  if (creating.value || !newTitle.value.trim()) return
  creating.value = true
  const { board, error } = await boardsStore.createBoard(newTitle.value)
  creating.value = false
  if (error === 'notSignedIn') return
  if (error || !board) {
    notify({ level: 'error', title: t('community.boards.createFailed') })
    return
  }
  newTitle.value = ''
  await pinTo(board)
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.boards.pickerTitle')">
    <template #body>
      <div class="flex flex-col gap-2">
        <p v-if="!boardsStore.boards.value.length" class="text-xs text-muted">
          {{ t('community.boards.pickerEmpty') }}
        </p>
        <ul v-else class="flex max-h-72 flex-col gap-1 overflow-y-auto">
          <li v-for="board in boardsStore.boards.value" :key="board.id">
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-md border border-default px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-elevated"
              :disabled="saving"
              @click="pinTo(board)"
            >
              <UIcon
                :name="board.visibility === 'private' ? 'i-lucide-lock' : 'i-lucide-layout-dashboard'"
                class="size-4 shrink-0 text-muted"
              />
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">{{ board.title }}</span>
              <UIcon name="i-lucide-bookmark-plus" class="size-4 shrink-0 text-primary" />
            </button>
          </li>
        </ul>

        <div class="mt-1 flex items-center gap-1.5 border-t border-default pt-3">
          <UInput
            v-model="newTitle"
            size="xs"
            class="flex-1"
            :placeholder="t('community.boards.newBoardPlaceholder')"
            :maxlength="80"
            @keydown.enter.prevent="createAndPin"
          />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-plus"
            :loading="creating"
            :disabled="!newTitle.trim()"
            :label="t('community.boards.newBoard')"
            @click="createAndPin"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>
