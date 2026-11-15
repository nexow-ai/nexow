<script setup lang="ts">
// A room's members: who's in it and what they are (owner, moderators), and — for whoever may
// act on them — moderation: name or remove moderators and hand the room over (the owner),
// mute, remove and ban (moderators, on people they outrank). Private rooms also add members
// from the viewer's own mutual friends. Leave is here for everyone.
//
// Ranks mirror 0208's private.chat_room_rank (owner 3 > moderator 2 > member 1); the server
// re-checks every action, this only decides what to offer.
import { notify } from '~/utils/notify'
import { useChatRoomMembers, type ChatRoomMember } from '~/composables/community/useChatRoomMembers'
import { MUTE_STEPS, restrictionActive, useChatRoomModeration } from '~/composables/community/useChatRoomModeration'
import type { ChatRoomKind, ChatRoomRole } from '~/composables/community/useChatRooms'

const props = defineProps<{ roomId: string, roomKind: ChatRoomKind, viewerRole: ChatRoomRole | null }>()
const emit = defineEmits<{ left: [] }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { members, loading, load, addMember, leave } = useChatRoomMembers(props.roomId)
const moderation = useChatRoomModeration(props.roomId)
const friends = useCommunityFriends()
const addOpen = ref(false)
const adding = ref<string | null>(null)
const query = ref('')
const confirm = ref<{ kind: 'ban' | 'transfer', member: ChatRoomMember } | null>(null)

const RANK: Record<ChatRoomRole, number> = { owner: 3, moderator: 2, member: 1 }
const viewerRank = computed(() => (props.viewerRole ? RANK[props.viewerRole] : 1))
const isPrivate = computed(() => props.roomKind === 'private')

watch(open, (isOpen) => {
  if (!isOpen) return
  void load()
  if (isPrivate.value) void friends.loadFriends()
  if (viewerRank.value >= 2) void moderation.loadRestrictions()
})

const memberIds = computed(() => new Set(members.value.map((m) => m.profileId)))
const addableFriends = computed(() => friends.friends.value.filter((f) => !memberIds.value.has(f.id)))
const mutedIds = computed(() => new Set(moderation.restrictions.value
  .filter((r) => r.kind === 'mute' && restrictionActive(r)).map((r) => r.profileId)))

const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  const ordered = [...members.value].sort((a, b) => RANK[b.role] - RANK[a.role])
  if (!q) return ordered
  return ordered.filter((m) => `${m.profile?.display_name ?? ''} ${m.profile?.username ?? ''}`.toLowerCase().includes(q))
})

function name(person: { display_name: string | null, username: string | null } | null): string {
  return person?.display_name || person?.username || t('community.post.unnamed')
}

function muteLabel(minutes: number | null): string {
  if (minutes === null) return t('community.chat.mod.muteUntilLifted')
  if (minutes < 60) return t('community.chat.mod.forMinutes', { n: minutes })
  if (minutes < 1440) return t('community.chat.mod.forHours', { n: minutes / 60 })
  return t('community.chat.mod.forDays', { n: minutes / 1440 })
}

async function run(action: Promise<{ error?: string }>, done: string, member: ChatRoomMember): Promise<void> {
  const { error } = await action
  if (error) {
    notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
    return
  }
  notify({ level: 'success', title: t(`community.chat.mod.done.${done}`, { name: name(member.profile) }) })
  await load()
  if (viewerRank.value >= 2) await moderation.loadRestrictions()
}

function actionsFor(member: ChatRoomMember) {
  const me = auth.userId.value
  if (!moderation.available.value || member.profileId === me) return []
  const groups: { label: string, icon: string, color?: 'error', onSelect?: () => void, children?: { label: string, onSelect: () => void }[] }[][] = []
  if (props.viewerRole === 'owner' && member.role !== 'owner') {
    groups.push([
      member.role === 'moderator'
        ? { label: t('community.chat.mod.removeModerator'), icon: 'i-lucide-shield-off', onSelect: () => void run(moderation.setRole(member.profileId, 'member'), 'role', member) }
        : { label: t('community.chat.mod.makeModerator'), icon: 'i-lucide-shield', onSelect: () => void run(moderation.setRole(member.profileId, 'moderator'), 'role', member) },
      { label: t('community.chat.mod.transfer'), icon: 'i-lucide-crown', onSelect: () => { confirm.value = { kind: 'transfer', member } } }
    ])
  }
  if (viewerRank.value > RANK[member.role]) {
    groups.push([
      mutedIds.value.has(member.profileId)
        ? { label: t('community.chat.mod.unmute'), icon: 'i-lucide-volume-2', onSelect: () => void run(moderation.unmute(member.profileId), 'unmute', member) }
        : {
            label: t('community.chat.mod.mute'),
            icon: 'i-lucide-volume-x',
            children: MUTE_STEPS.map((minutes) => ({ label: muteLabel(minutes), onSelect: () => void run(moderation.mute(member.profileId, minutes), 'mute', member) }))
          },
      { label: t('community.chat.mod.kick'), icon: 'i-lucide-user-minus', onSelect: () => void run(moderation.kick(member.profileId), 'kick', member) },
      { label: t('community.chat.mod.ban'), icon: 'i-lucide-ban', color: 'error', onSelect: () => { confirm.value = { kind: 'ban', member } } }
    ])
  }
  return groups
}

async function onConfirm() {
  const c = confirm.value
  confirm.value = null
  if (!c) return
  if (c.kind === 'ban') await run(moderation.ban(c.member.profileId), 'ban', c.member)
  else await run(moderation.transfer(c.member.profileId), 'transfer', c.member)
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
      <div class="flex flex-col gap-3" data-testid="room-members-panel">
        <UInput
          v-if="members.length > 12"
          v-model="query"
          icon="i-lucide-search"
          size="sm"
          :placeholder="t('community.chat.members.search')"
        />
        <div v-if="loading" class="flex justify-center py-4">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        </div>
        <ul v-else class="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
          <li
            v-for="member in shown"
            :key="member.profileId"
            class="flex items-center gap-2 rounded-md px-2 py-1.5"
            data-testid="room-member"
          >
            <UAvatar :src="member.profile?.avatar_url ?? undefined" :alt="name(member.profile)" size="2xs" />
            <span class="min-w-0 flex-1 truncate text-sm text-default">{{ name(member.profile) }}</span>
            <UBadge v-if="mutedIds.has(member.profileId)" color="warning" variant="subtle" size="sm">
              {{ t('community.chat.mod.mutedBadge') }}
            </UBadge>
            <UBadge v-if="member.role === 'owner'" color="primary" variant="subtle" size="sm">
              {{ t('community.chat.members.owner') }}
            </UBadge>
            <UBadge v-else-if="member.role === 'moderator'" color="info" variant="subtle" size="sm">
              {{ t('community.chat.members.moderator') }}
            </UBadge>
            <UDropdownMenu v-if="actionsFor(member).length" :items="actionsFor(member)" :content="{ align: 'end' }">
              <UButton
                icon="i-lucide-ellipsis-vertical"
                color="neutral"
                variant="ghost"
                size="3xs"
                square
                :aria-label="t('community.chat.mod.memberActions', { name: name(member.profile) })"
              />
            </UDropdownMenu>
          </li>
        </ul>

        <CommunityChatRoomInvites v-if="isPrivate && viewerRank >= 2 && moderation.available.value" :room-id="roomId" />

        <template v-if="isPrivate">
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
        </template>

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

  <UiModal
    :open="!!confirm"
    :title="confirm ? t(`community.chat.mod.${confirm.kind}ConfirmTitle`, { name: name(confirm.member.profile) }) : ''"
    @update:open="(v: boolean) => { if (!v) confirm = null }"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <p class="text-sm text-muted">{{ confirm ? t(`community.chat.mod.${confirm.kind}Confirm`) : '' }}</p>
        <div class="flex justify-end gap-2">
          <UButton :label="t('community.chat.create.cancel')" color="neutral" variant="ghost" size="sm" @click="confirm = null" />
          <UButton
            :label="confirm?.kind === 'ban' ? t('community.chat.mod.ban') : t('community.chat.mod.transfer')"
            :color="confirm?.kind === 'ban' ? 'error' : 'primary'"
            size="sm"
            data-testid="room-mod-confirm"
            @click="onConfirm"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>
