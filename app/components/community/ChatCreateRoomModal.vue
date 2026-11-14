<script setup lang="ts">
// Create-room modal for Community Chat: Public/Private toggle, title +
// description, and for Private a mutual-friends picker — near-identical to
// MessagesGroupList.vue's create-group-from-friends modal — with a live
// counter against the 50-member cap create_chat_room enforces server-side.
import { notify } from '~/utils/notify'
import { useAuth } from '~/composables/account/useAuth'
import { useChatRooms } from '~/composables/community/useChatRooms'
import { ROOM_CATEGORIES, ROOM_CATEGORY_ICONS, type RoomCategory } from '~/community/roomCategories'
import { useChatMediaUpload } from '~/composables/community/useChatMediaUpload'

const emit = defineEmits<{ created: [roomId: string] }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { createRoom } = useChatRooms()
const { uploadRoomCover } = useChatMediaUpload()
const friends = useCommunityFriends()

const MEMBER_CAP = 50

const kind = ref<'public' | 'private'>('public')
const title = ref('')
const description = ref('')
const selected = ref<Set<string>>(new Set())
const creating = ref(false)

const coverFile = ref<File | null>(null)
const coverPreviewUrl = ref<string | null>(null)
const coverFileInput = ref<HTMLInputElement | null>(null)

// Every room has a picture or a video: it IS the room's card in the Rooms grid.
const canCreate = computed(() => title.value.trim().length > 0 && !!coverFile.value && !creating.value)

function onCoverClick() {
  coverFileInput.value?.click()
}

function onCoverChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (coverPreviewUrl.value) URL.revokeObjectURL(coverPreviewUrl.value)
  coverFile.value = file
  coverPreviewUrl.value = URL.createObjectURL(file)
}

function clearCover() {
  if (coverPreviewUrl.value) URL.revokeObjectURL(coverPreviewUrl.value)
  coverFile.value = null
  coverPreviewUrl.value = null
}

function toggleMember(id: string) {
  if (selected.value.size >= MEMBER_CAP && !selected.value.has(id)) return
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

function friendName(person: { display_name: string | null, username: string | null }): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

// What the room is about (0210). Optional; sent only when picked.
const category = ref<RoomCategory | null>(null)
const categoryItems = computed(() => [
  { label: t('community.chat.categories.none'), value: null },
  ...ROOM_CATEGORIES.map((c) => ({ label: t(`community.chat.categories.${c}`), value: c, icon: ROOM_CATEGORY_ICONS[c] }))
])

function reset() {
  kind.value = 'public'
  category.value = null
  title.value = ''
  description.value = ''
  selected.value = new Set()
  clearCover()
}

async function onCreate() {
  if (!canCreate.value) return
  const uid = auth.userId.value
  if (!uid) return
  creating.value = true
  try {
    let cover: { url: string, kind: 'image' | 'video' } | null = null
    if (coverFile.value) {
      const uploaded = await uploadRoomCover(coverFile.value, uid)
      if (uploaded.error || !uploaded.url || !uploaded.kind) {
        notify({ level: 'error', title: t(`community.chat.media.${uploaded.error ?? 'failed'}`) })
        return
      }
      cover = { url: uploaded.url, kind: uploaded.kind }
    }

    const { roomId, error } = await createRoom(
      kind.value,
      title.value,
      description.value,
      kind.value === 'private' ? [...selected.value] : [],
      cover,
      category.value
    )
    if (error || !roomId) {
      notify({ level: 'error', title: t(`community.chat.errors.${error ?? 'failed'}`) })
      return
    }
    open.value = false
    emit('created', roomId)
    reset()
  } finally {
    creating.value = false
  }
}

watch(open, (isOpen) => {
  if (isOpen) void friends.loadFriends()
})
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.chat.create.title')">
    <template #body>
      <div class="flex flex-col gap-3">
        <div class="flex gap-2">
          <button
            type="button"
            class="flex-1 rounded-lg border px-3 py-2 text-left transition"
            :class="kind === 'public' ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated'"
            @click="kind = 'public'"
          >
            <span class="flex items-center gap-1.5 text-sm font-semibold text-highlighted">
              <UIcon name="i-lucide-globe" class="size-4" />
              {{ t('community.chat.create.publicLabel') }}
            </span>
            <span class="mt-0.5 block text-[11px] text-dimmed">{{ t('community.chat.create.publicHint') }}</span>
          </button>
          <button
            type="button"
            class="flex-1 rounded-lg border px-3 py-2 text-left transition"
            :class="kind === 'private' ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated'"
            @click="kind = 'private'"
          >
            <span class="flex items-center gap-1.5 text-sm font-semibold text-highlighted">
              <UIcon name="i-lucide-lock" class="size-4" />
              {{ t('community.chat.create.privateLabel') }}
            </span>
            <span class="mt-0.5 block text-[11px] text-dimmed">{{ t('community.chat.create.privateHint') }}</span>
          </button>
        </div>

        <input ref="coverFileInput" type="file" accept="image/*,video/*" class="hidden" @change="onCoverChange">
        <!-- The cover, previewed in the card's own phone shape. Required. -->
        <div class="flex items-center gap-3">
        <div
          class="relative flex aspect-[9/16] w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-dashed border-default bg-elevated/40 transition hover:bg-elevated/70"
          data-testid="room-cover-picker"
        >
          <template v-if="coverPreviewUrl">
            <video
              v-if="coverFile?.type.startsWith('video/')"
              :src="coverPreviewUrl"
              muted
              playsinline
              preload="metadata"
              class="h-full w-full object-cover"
            />
            <img v-else :src="coverPreviewUrl" alt="" class="h-full w-full object-cover">
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="solid"
              size="3xs"
              square
              class="absolute right-1.5 top-1.5"
              :aria-label="t('community.chat.create.removeCover')"
              @click="clearCover"
            />
          </template>
          <button
            v-else
            type="button"
            class="flex flex-col items-center gap-1 text-dimmed transition hover:text-muted"
            @click="onCoverClick"
          >
            <UIcon name="i-lucide-image-plus" class="size-5" />
            <span class="px-1 text-center text-[11px] font-medium">{{ t('community.chat.create.addCover') }}</span>
          </button>
        </div>
        <p class="text-xs leading-4 text-muted">{{ t('community.chat.create.coverHint') }}</p>
        </div>

        <UInput
          v-model="title"
          :placeholder="t('community.chat.create.titlePlaceholder')"
          size="sm"
          :maxlength="80"
        />
        <UTextarea
          v-model="description"
          :placeholder="t('community.chat.create.descriptionPlaceholder')"
          :rows="2"
          size="sm"
          :maxlength="280"
        />
        <USelect
          v-model="category"
          :items="categoryItems"
          size="sm"
          :placeholder="t('community.chat.categories.pick')"
          data-testid="room-create-category"
        />

        <div v-if="kind === 'private'">
          <p class="mb-1.5 flex items-center justify-between text-xs font-medium text-muted">
            <span>{{ t('community.chat.create.pickFriends') }}</span>
            <span class="tabular-nums text-dimmed">{{ selected.size }}/{{ MEMBER_CAP }}</span>
          </p>
          <p v-if="!friends.friends.value.length" class="text-xs text-dimmed">
            {{ t('community.chat.create.noFriends') }}
          </p>
          <div v-else class="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
            <button
              v-for="person in friends.friends.value"
              :key="person.id"
              type="button"
              class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition hover:bg-elevated"
              :class="selected.has(person.id) ? 'bg-primary/10' : ''"
              @click="toggleMember(person.id)"
            >
              <UAvatar :src="person.avatar_url ?? undefined" :alt="friendName(person)" size="2xs" />
              <span class="min-w-0 flex-1 truncate text-sm text-default">{{ friendName(person) }}</span>
              <UIcon
                :name="selected.has(person.id) ? 'i-lucide-check-circle-2' : 'i-lucide-circle'"
                class="size-4 shrink-0"
                :class="selected.has(person.id) ? 'text-primary' : 'text-dimmed'"
              />
            </button>
          </div>
        </div>

        <div class="flex justify-end gap-2">
          <UButton
            :label="t('community.chat.create.cancel')"
            color="neutral"
            variant="ghost"
            size="sm"
            @click="open = false"
          />
          <UButton
            :label="t('community.chat.create.confirm')"
            color="primary"
            size="sm"
            :disabled="!canCreate"
            :loading="creating"
            @click="onCreate"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>
