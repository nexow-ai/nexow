<script setup lang="ts">
// The Web Share Target landing route: everything shared INTO Nexow arrives
// here as /share?url=…&title=…&text=… — from the Android/desktop share sheet
// (manifest.share_target), an iOS Shortcut, a bookmarklet, or a pasted link.
//
// The whole page is one job: get the link onto a board in as few taps as
// possible. Share sheet → this page → tap a board → done. The last board used
// is promoted to a single big button, so the common case really is two taps.
// Visibility is not asked for: it belongs to the board (public/private), which
// is exactly where people already think about it.
import { notify } from '~/utils/notify'
import { firstUrlIn, linkDisplayTitle, linkProviderIcon, linkProviderLabel } from '~/utils/community/boardLink'
import type { SharePayload } from '~/composables/community/useShareTarget'
import type { BoardLinkMeta, ProfileBoard, ProfileBoardItem } from '~/types/boards'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const auth = useAuth()
const { openAuth } = useAuthModal()
const boardsStore = useProfileBoards()
const shareTarget = useShareTarget()

const payload = ref<SharePayload | null>(null)
const preview = ref<BoardLinkMeta | null>(null)
const resolving = ref(false)
const savingTo = ref<string | null>(null)
const savedTo = ref<ProfileBoard | null>(null)
/** The row we inserted, kept so Undo can take it back off the board. Null when
 *  the link was already there (nothing of ours to undo). */
const savedItem = ref<ProfileBoardItem | null>(null)
const undoing = ref(false)
/** Auto-save fires at most once per visit — after an undo or a manual pick the
 *  user is driving, and re-saving behind them would be hostile. */
const autoSaveSpent = ref(false)
const pasteDraft = ref('')
const newTitle = ref('')
const creating = ref(false)

const signedIn = computed(() => auth.isAuthenticated.value && !!auth.userId.value)
const sharedUrl = computed(() => payload.value?.url ?? '')
const displayTitle = computed(() =>
  preview.value?.title || payload.value?.title || linkDisplayTitle(sharedUrl.value, preview.value)
)
const providerLabel = computed(() =>
  linkProviderLabel(preview.value?.provider, sharedUrl.value, preview.value?.siteName)
)

// Last-used board first: it is the one big tap that finishes the flow.
const lastBoard = computed<ProfileBoard | null>(() => {
  const id = shareTarget.lastBoardId()
  return boardsStore.boards.value.find((board) => board.id === id) ?? null
})
const otherBoards = computed(() => boardsStore.boards.value.filter((board) => board.id !== lastBoard.value?.id))

async function resolvePreview(url: string) {
  resolving.value = true
  try {
    const { url: _resolved, ...meta } = await $fetch<BoardLinkMeta & { url: string }>('/api/boards/resolve-link', {
      method: 'POST',
      body: { url }
    })
    preview.value = {
      ...meta,
      // The share sheet's own title beats nothing at all when the page refuses
      // to unfurl (Instagram usually refuses).
      ...(meta.title ? {} : payload.value?.title ? { title: payload.value.title } : {})
    }
  } catch {
    // A preview is a nicety; the link still saves without one.
    preview.value = {
      provider: 'web',
      ...(payload.value?.title ? { title: payload.value.title } : {})
    }
  } finally {
    resolving.value = false
  }
}

function acceptPayload(next: SharePayload) {
  payload.value = next
  preview.value = null
  savedTo.value = null
  // Stash before any auth detour: OAuth returns to this path but without the
  // query string, and email confirmation lands on '/' altogether.
  shareTarget.stashPending(next)
  if (signedIn.value) void resolvePreview(next.url)
}

function acceptPasted() {
  const url = firstUrlIn(pasteDraft.value)
  if (!url) {
    notify({ level: 'error', title: t('community.saveLink.pasteInvalid') })
    return
  }
  pasteDraft.value = ''
  acceptPayload({ url })
}

async function saveTo(board: ProfileBoard) {
  const url = sharedUrl.value
  if (!url || savingTo.value) return
  savingTo.value = board.id
  const { item, error } = await boardsStore.addLinkItem(board.id, url, preview.value)
  savingTo.value = null

  if (error === 'notSignedIn') return
  if (error === 'alreadySaved') {
    notify({ level: 'info', title: t('community.saveLink.alreadySaved', { board: board.title }) })
    shareTarget.rememberBoard(board.id)
    shareTarget.clearPending()
    savedItem.value = null
    savedTo.value = board
    return
  }
  if (error) {
    notify({ level: 'error', title: t('community.saveLink.saveFailed') })
    return
  }
  shareTarget.rememberBoard(board.id)
  shareTarget.clearPending()
  savedItem.value = item ?? null
  savedTo.value = board
}

// Land → saved, with nothing to tap. The board list is still one tap away
// through Undo / "save to another board", so this buys a tap without taking the
// choice away. It waits for the preview so the tile arrives complete rather
// than as a bare URL that fills in later.
async function maybeAutoSave() {
  if (autoSaveSpent.value || savedTo.value || savingTo.value) return
  if (!payload.value || !signedIn.value || resolving.value || !preview.value) return
  const board = lastBoard.value
  if (!board) return
  autoSaveSpent.value = true
  await saveTo(board)
}

watch(
  () => [
    !!payload.value,
    signedIn.value,
    resolving.value,
    !!preview.value,
    boardsStore.boards.value.length
  ] as const,
  () => { void maybeAutoSave() },
  { immediate: true }
)

async function undoSave() {
  const item = savedItem.value
  if (!item || undoing.value) return
  undoing.value = true
  const { error } = await boardsStore.removeItem(item)
  undoing.value = false
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.saveLink.undoFailed') })
    return
  }
  autoSaveSpent.value = true
  savedItem.value = null
  savedTo.value = null
  notify({ level: 'info', title: t('community.saveLink.undone') })
}

async function createAndSave() {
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
  await saveTo(board)
}

function shareAnother() {
  // Keeps the save that already happened — the picker reopens to put the link
  // on a SECOND board. Spending the auto-save here stops the watcher from
  // immediately re-saving it to the board we just came from.
  autoSaveSpent.value = true
  savedItem.value = null
  savedTo.value = null
}

onMounted(() => {
  // A share that survived a sign-in round trip comes back from the stash: the
  // query is gone by then, the payload is not.
  const next = sharePayloadFromQuery(route.query) ?? shareTarget.readPending()
  if (next) acceptPayload(next)
})

// Sign-in can complete after the share lands (modal, or an OAuth return): both
// the board list and the preview need a session, so they wait for one.
watch(signedIn, (isSignedIn) => {
  if (!isSignedIn) return
  void boardsStore.loadOwnBoards()
  if (payload.value && !preview.value && !resolving.value) void resolvePreview(payload.value.url)
}, { immediate: true })

useHead(() => ({ title: t('community.saveLink.title') }))
</script>

<template>
  <main class="flex min-h-dvh flex-col bg-default text-default">
    <header class="flex h-14 shrink-0 items-center gap-3 border-b border-default px-4">
      <UiNexowMarkIcon size="sm" class="shrink-0 text-highlighted" />
      <h1 class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">{{ t('community.saveLink.title') }}</h1>
      <UButton
        to="/"
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('community.saveLink.close')"
      />
    </header>

    <div class="mx-auto flex w-full max-w-lg flex-1 flex-col gap-4 p-4">
      <!-- What was shared -->
      <section v-if="payload" class="overflow-hidden rounded-xl border border-default bg-elevated/40">
        <div class="flex gap-3 p-3">
          <div class="relative size-20 shrink-0 overflow-hidden rounded-lg bg-elevated">
            <img
              v-if="preview?.thumbnailUrl"
              :src="preview.thumbnailUrl"
              :alt="displayTitle"
              class="size-full object-cover"
              referrerpolicy="no-referrer"
            >
            <span v-else class="flex size-full items-center justify-center">
              <UIcon :name="linkProviderIcon(preview?.provider)" class="size-7 text-dimmed" />
            </span>
          </div>
          <div class="flex min-w-0 flex-1 flex-col justify-center gap-1">
            <span class="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-dimmed">
              <UIcon :name="linkProviderIcon(preview?.provider)" class="size-3.5" />
              {{ providerLabel }}
              <UIcon v-if="resolving" name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
            </span>
            <p class="line-clamp-2 text-sm font-medium leading-snug text-highlighted">{{ displayTitle }}</p>
            <p v-if="preview?.authorName" class="truncate text-xs text-muted">{{ preview.authorName }}</p>
          </div>
        </div>
        <a
          :href="sharedUrl"
          target="_blank"
          rel="noopener noreferrer nofollow"
          class="flex items-center gap-1.5 border-t border-default px-3 py-2 text-xs text-muted transition-colors hover:text-highlighted"
        >
          <UIcon name="i-lucide-external-link" class="size-3.5 shrink-0" />
          <span class="truncate">{{ sharedUrl }}</span>
        </a>
      </section>

      <!-- Nothing shared: paste a link instead -->
      <section v-else class="flex flex-col gap-2 rounded-xl border border-dashed border-default p-4">
        <p class="text-sm font-medium text-highlighted">{{ t('community.saveLink.pasteTitle') }}</p>
        <p class="text-xs text-muted">{{ t('community.saveLink.pasteHint') }}</p>
        <div class="mt-1 flex items-center gap-1.5">
          <UInput
            v-model="pasteDraft"
            class="flex-1"
            type="url"
            inputmode="url"
            :placeholder="t('community.saveLink.pastePlaceholder')"
            @keydown.enter.prevent="acceptPasted"
          />
          <UButton
            color="primary"
            icon="i-lucide-arrow-right"
            :disabled="!pasteDraft.trim()"
            :aria-label="t('community.saveLink.pasteSubmit')"
            @click="acceptPasted"
          />
        </div>
      </section>

      <!-- Signed out: keep the payload, ask for a session -->
      <section v-if="payload && !signedIn" class="flex flex-col items-start gap-3 rounded-xl border border-default bg-elevated/40 p-4">
        <p class="text-sm text-muted">{{ t('community.saveLink.signInHint') }}</p>
        <UButton color="primary" icon="i-lucide-user-plus" @click="openAuth('email')">
          {{ t('community.saveLink.signIn') }}
        </UButton>
      </section>

      <!-- Saved -->
      <section v-else-if="savedTo" class="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
        <p class="flex items-center gap-2 text-sm font-medium text-highlighted">
          <UIcon name="i-lucide-check-circle-2" class="size-5 shrink-0 text-primary" />
          {{ t('community.saveLink.saved', { board: savedTo.title }) }}
        </p>
        <p class="text-xs text-muted">
          {{ savedTo.visibility === 'private' ? t('community.saveLink.savedPrivate') : t('community.saveLink.savedPublic') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <UButton
            v-if="savedItem"
            color="neutral"
            variant="soft"
            icon="i-lucide-undo-2"
            :loading="undoing"
            @click="undoSave"
          >
            {{ t('community.saveLink.undo') }}
          </UButton>
          <UButton color="neutral" variant="soft" icon="i-lucide-bookmark-plus" @click="shareAnother">
            {{ t('community.saveLink.saveElsewhere') }}
          </UButton>
          <UButton to="/" color="primary" icon="i-lucide-layout-dashboard">
            {{ t('community.saveLink.done') }}
          </UButton>
        </div>
      </section>

      <!-- Board picker: the second tap -->
      <section v-else-if="payload" class="flex flex-col gap-2">
        <p class="px-0.5 text-xs font-medium uppercase tracking-wide text-dimmed">{{ t('community.saveLink.chooseBoard') }}</p>

        <UButton
          v-if="lastBoard"
          size="xl"
          color="primary"
          variant="solid"
          block
          class="justify-start"
          :icon="lastBoard.visibility === 'private' ? 'i-lucide-lock' : 'i-lucide-globe'"
          :loading="savingTo === lastBoard.id"
          :disabled="!!savingTo"
          @click="saveTo(lastBoard)"
        >
          {{ t('community.saveLink.saveTo', { board: lastBoard.title }) }}
        </UButton>

        <p v-if="boardsStore.loading.value && !boardsStore.boards.value.length" class="px-0.5 text-xs text-muted">
          {{ t('community.saveLink.loadingBoards') }}
        </p>
        <p v-else-if="!boardsStore.boards.value.length" class="px-0.5 text-xs text-muted">
          {{ t('community.boards.pickerEmpty') }}
        </p>

        <ul v-if="otherBoards.length" class="flex flex-col gap-1.5">
          <li v-for="board in otherBoards" :key="board.id">
            <button
              type="button"
              class="flex w-full items-center gap-3 rounded-lg border border-default px-3 py-3 text-left transition-colors hover:border-primary/40 hover:bg-elevated disabled:opacity-60"
              :disabled="!!savingTo"
              @click="saveTo(board)"
            >
              <UIcon
                :name="board.visibility === 'private' ? 'i-lucide-lock' : 'i-lucide-globe'"
                class="size-4 shrink-0 text-muted"
              />
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">{{ board.title }}</span>
              <UIcon
                :name="savingTo === board.id ? 'i-lucide-loader-circle' : 'i-lucide-bookmark-plus'"
                class="size-4 shrink-0 text-primary"
                :class="savingTo === board.id ? 'animate-spin' : ''"
              />
            </button>
          </li>
        </ul>

        <div class="mt-1 flex items-center gap-1.5 border-t border-default pt-3">
          <UInput
            v-model="newTitle"
            class="flex-1"
            :placeholder="t('community.boards.newBoardPlaceholder')"
            :maxlength="80"
            @keydown.enter.prevent="createAndSave"
          />
          <UButton
            color="neutral"
            variant="soft"
            icon="i-lucide-plus"
            :loading="creating"
            :disabled="!newTitle.trim() || !!savingTo"
            :label="t('community.boards.newBoard')"
            @click="createAndSave"
          />
        </div>
      </section>

      <p class="mt-auto px-0.5 pt-4 text-[11px] leading-relaxed text-dimmed">{{ t('community.saveLink.footerHint') }}</p>
    </div>

    <AccountAuthModal />
  </main>
</template>
