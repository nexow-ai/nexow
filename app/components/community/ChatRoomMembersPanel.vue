<script setup lang="ts">
// Private-room roster: add (from the caller's mutual friends), remove
// (owner-only, RLS-enforced), leave. This is the genuinely new membership-
// management surface dm_groups never had to build, since a DM group is
// closed at creation — see useChatRoomMembers.ts.
import { notify } from '~/utils/notify'
import { useChatRoomMembers } from '~/composables/community/useChatRoomMembers'

const props = defineProps<{ roomId: string, viewerIsOwner: boolean }>()
const emit = defineEmits<{ left: [] }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const { members, loading, load, addMember, removeMember, leave } = useChatRoomMembers(props.roomId)
const friends = useCommunityFriends()
const addOpen = ref(false)
const adding = ref<string | null>(null)

watch(open, (isOpen) => {
  if (isOpen) {
    void load()
    void friends.loadFriends()
  }
})

const memberIds = computed(() => new Set(members.value.map((m) => m.profileId)))
const addableFriends = computed(() => friends.friends.value.filter((f) => !memberIds.value.has(f.id)))

function name(person: { display_name: string | null, username: string | null }): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

async function onAdd(profileId: string) {
  adding.value = profileId
  try {
    const { error } = await addMember(profileId)
    if (error) notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
  } finally {
    adding.value = null
  }
}

async function onLeave() {
  await leave()
  open.value = false
  emit('left')
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.chat.members.title')">
    <template #body>
      <div class="flex flex-col gap-3">
        <div v-if="loading" class="flex justify-center py-4">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        </div>
        <ul v-else class="flex flex-col gap-0.5">
          <li
            v-for="member in members"
            :key="member.profileId"
            class="flex items-center gap-2 rounded-md px-2 py-1.5"
          >
            <UAvatar
              :src="member.profile?.avatar_url ?? undefined"
              :alt="member.profile ? name(member.profile) : ''"
              size="2xs"
            />
            <span class="min-w-0 flex-1 truncate text-sm text-default">
              {{ member.profile ? name(member.profile) : t('community.post.unnamed') }}
            </span>
            <UBadge v-if="member.role === 'owner'" color="primary" variant="subtle" size="sm">
              {{ t('community.chat.members.owner') }}
            </UBadge>
            <UButton
              v-if="viewerIsOwner && member.role !== 'owner'"
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :aria-label="t('community.chat.members.remove')"
              @click="removeMember(member.profileId)"
            />
          </li>
        </ul>

        <UButton
          :label="t('community.chat.members.add')"
          icon="i-lucide-user-plus"
          color="neutral"
          variant="soft"
          size="sm"
          block
          @click="addOpen = !addOpen"
        />
        <div v-if="addOpen" class="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
          <p v-if="!addableFriends.length" class="px-2 text-xs text-dimmed">
            {{ t('community.chat.create.noFriends') }}
          </p>
          <button
            v-for="person in addableFriends"
            :key="person.id"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition hover:bg-elevated"
            :disabled="adding === person.id"
            @click="onAdd(person.id)"
          >
            <UAvatar :src="person.avatar_url ?? undefined" :alt="name(person)" size="2xs" />
            <span class="min-w-0 flex-1 truncate text-sm text-default">{{ name(person) }}</span>
            <UIcon v-if="adding === person.id" name="i-lucide-loader-circle" class="size-3.5 animate-spin text-dimmed" />
            <UIcon v-else name="i-lucide-plus" class="size-3.5 text-dimmed" />
          </button>
        </div>

        <UButton
          :label="t('community.chat.members.leave')"
          icon="i-lucide-log-out"
          color="error"
          variant="ghost"
          size="sm"
          @click="onLeave"
        />
      </div>
    </template>
  </UiModal>
</template>
