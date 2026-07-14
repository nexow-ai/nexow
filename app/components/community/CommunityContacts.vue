<script setup lang="ts">
// The Contacts tab: three relation sub-tabs (Contacts / Followers / Following)
// plus a Blocked view, and an inline 1:1 DM chat opened from a row.
//
// Relations come from the useCommunityContacts singleton (loaded + kept live by
// the panel). DM availability follows the server rule: you can message people
// who follow you (contacts both ways, followers one-way), not people you only
// follow — the Following tab surfaces that with a disabled, hinted DM control.
import { notify } from '~/utils/notify'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityContacts'

const { t } = useI18n()
const {
  contacts, followers, following, blocked, unreadByPeer,
  followBack, unfollow, removeContact, block, unblock, markPeerRead, loadUnread
} = useCommunityContacts()

type SubTab = 'contacts' | 'followers' | 'following'
const subtab = ref<SubTab>('contacts')
const showBlocked = ref(false)
const activeChat = ref<RelationPerson | null>(null)

const subtabItems = computed(() => [
  { value: 'contacts' as const, label: t('community.contacts.tabs.contacts'), icon: 'i-lucide-contact' },
  { value: 'followers' as const, label: t('community.contacts.tabs.followers'), icon: 'i-lucide-user-check' },
  { value: 'following' as const, label: t('community.contacts.tabs.following'), icon: 'i-lucide-user-round-plus' }
])

const currentList = computed<RelationPerson[]>(() =>
  subtab.value === 'contacts' ? contacts.value
    : subtab.value === 'followers' ? followers.value
      : following.value
)

const emptyText = computed(() => {
  if (subtab.value === 'contacts') return t('community.contacts.emptyContacts')
  if (subtab.value === 'followers') return t('community.contacts.emptyFollowers')
  return t('community.contacts.emptyFollowing')
})

function personName(person: RelationPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

function menuFor(person: RelationPerson) {
  const first: { label: string, icon: string, onSelect: () => void }[] = []
  if (subtab.value === 'contacts') {
    first.push({ label: t('community.contacts.remove'), icon: 'i-lucide-user-minus', onSelect: () => onRemove(person) })
  } else if (subtab.value === 'following') {
    first.push({ label: t('community.actions.unfollow'), icon: 'i-lucide-user-minus', onSelect: () => onUnfollow(person) })
  } else if (subtab.value === 'followers' && person.followedByViewer) {
    first.push({ label: t('community.actions.unfollow'), icon: 'i-lucide-user-minus', onSelect: () => onUnfollow(person) })
  }
  return [
    first,
    [{ label: t('community.contacts.block'), icon: 'i-lucide-shield-ban', color: 'error' as const, onSelect: () => onBlock(person) }]
  ]
}

async function onRemove(person: RelationPerson) {
  const { error } = await removeContact(person)
  if (error) notify({ level: 'error', title: t('community.contacts.actionFailed') })
}

async function onUnfollow(person: RelationPerson) {
  const { error } = await unfollow(person)
  if (error) notify({ level: 'error', title: t('community.contacts.actionFailed') })
}

async function onFollowBack(person: RelationPerson) {
  const { error } = await followBack(person)
  if (error) notify({ level: 'error', title: t('community.people.followFailed') })
}

async function onBlock(person: RelationPerson) {
  if (activeChat.value?.id === person.id) activeChat.value = null
  const { error } = await block(person)
  if (error) notify({ level: 'error', title: t('community.contacts.actionFailed') })
}

async function onUnblock(person: RelationPerson) {
  const { error } = await unblock(person)
  if (error) notify({ level: 'error', title: t('community.contacts.actionFailed') })
}

function openChat(person: RelationPerson) {
  if (!canDm(person)) return
  markPeerRead(person.id)
  activeChat.value = person
}

function closeChat() {
  activeChat.value = null
  void loadUnread()
}
</script>

<template>
  <div class="flex h-full flex-col">
    <CommunityChat v-if="activeChat" :peer="activeChat" @back="closeChat" />

    <template v-else>
      <!-- Sub-tabs + blocked toggle -->
      <div class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
        <div class="min-w-0 flex-1" :class="showBlocked ? 'pointer-events-none opacity-40' : ''">
          <UiSegmentedControl
            fill
            :model-value="subtab"
            :items="subtabItems"
            @update:model-value="subtab = $event as SubTab"
          />
        </div>
        <UButton
          icon="i-lucide-shield"
          :color="showBlocked ? 'primary' : 'neutral'"
          :variant="showBlocked ? 'soft' : 'ghost'"
          size="xs"
          square
          :aria-label="$t('community.contacts.blocked')"
          @click="showBlocked = !showBlocked"
        />
      </div>

      <!-- Blocked list -->
      <div v-if="showBlocked" class="min-h-0 flex-1 overflow-y-auto">
        <p v-if="!blocked.length" class="p-6 text-center text-sm text-dimmed">
          {{ $t('community.contacts.emptyBlocked') }}
        </p>
        <ul v-else class="flex flex-col">
          <li
            v-for="person in blocked"
            :key="person.id"
            class="flex items-center gap-2 border-b border-default px-3 py-2.5"
          >
            <NuxtLink v-if="person.username" :to="`/${person.username}`" class="shrink-0 rounded-full">
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
            </NuxtLink>
            <UAvatar v-else :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
            <div class="min-w-0 flex-1">
              <component
                :is="person.username ? 'NuxtLink' : 'span'"
                :to="person.username ? `/${person.username}` : undefined"
                class="block truncate text-sm font-medium text-highlighted hover:underline"
              >
                {{ personName(person) }}
              </component>
              <NuxtLink
                v-if="person.username"
                :to="`/${person.username}`"
                class="block truncate text-[11px] text-dimmed hover:text-muted hover:underline"
              >
                @{{ person.username }}
              </NuxtLink>
            </div>
            <UButton
              :label="$t('community.contacts.unblock')"
              icon="i-lucide-shield-check"
              color="neutral"
              variant="subtle"
              size="3xs"
              @click="onUnblock(person)"
            />
          </li>
        </ul>
      </div>

      <!-- Relation list -->
      <div v-else class="min-h-0 flex-1 overflow-y-auto">
        <p v-if="!currentList.length" class="p-6 text-center text-sm text-dimmed">
          {{ emptyText }}
        </p>
        <ul v-else class="flex flex-col">
          <li
            v-for="person in currentList"
            :key="person.id"
            class="flex items-center gap-2 border-b border-default px-3 py-2.5"
          >
            <NuxtLink v-if="person.username" :to="`/${person.username}`" class="relative shrink-0 rounded-full">
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
              <span
                v-if="unreadByPeer[person.id]"
                class="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-default"
              />
            </NuxtLink>
            <div v-else class="relative shrink-0">
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
              <span
                v-if="unreadByPeer[person.id]"
                class="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-default"
              />
            </div>

            <div class="min-w-0 flex-1">
              <component
                :is="person.username ? 'NuxtLink' : 'span'"
                :to="person.username ? `/${person.username}` : undefined"
                class="block truncate text-sm font-medium text-highlighted hover:underline"
              >
                {{ personName(person) }}
              </component>
              <NuxtLink
                v-if="person.username"
                :to="`/${person.username}`"
                class="block truncate text-[11px] text-dimmed hover:text-muted hover:underline"
              >
                @{{ person.username }}
              </NuxtLink>
            </div>

            <!-- Follow back (followers you don't follow yet) -->
            <UButton
              v-if="subtab === 'followers' && !person.followedByViewer"
              :label="$t('community.actions.follow')"
              icon="i-lucide-user-plus"
              color="primary"
              variant="soft"
              size="3xs"
              @click="onFollowBack(person)"
            />

            <!-- DM: enabled when they follow you; hinted-disabled otherwise -->
            <UButton
              v-if="canDm(person)"
              icon="i-lucide-message-circle"
              color="primary"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('community.messages.open')"
              @click="openChat(person)"
            />
            <UTooltip v-else :text="$t('community.messages.needsMutualShort')">
              <UButton
                icon="i-lucide-message-circle-off"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                disabled
                :aria-label="$t('community.messages.unavailable')"
              />
            </UTooltip>

            <UDropdownMenu :items="menuFor(person)" :content="{ align: 'end' }">
              <UButton
                icon="i-lucide-ellipsis-vertical"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                :aria-label="$t('community.contacts.moreActions', { name: personName(person) })"
              />
            </UDropdownMenu>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>
