<script setup lang="ts">
// One relation list for the Messages tab — Contacts, Followers, Following, or the
// Blocked view — with per-row actions (follow-back, unfollow / remove, block /
// unblock) and a DM affordance. Opening a chat is delegated upward via `open`;
// the Messages tab owns the active thread. Rows show a live online dot and an
// unread pip so the list doubles as a people-first way into a conversation.
//
// DM availability follows the server rule (public.can_dm): you can message people
// who follow you. The Following tab therefore shows a hinted-disabled DM control.
import { notify } from '~/utils/notify'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityContacts'
import { useDmPresence } from '~/composables/community/useDmPresence'

const props = defineProps<{ kind: 'contacts' | 'followers' | 'following' | 'blocked' }>()
const emit = defineEmits<{ open: [person: RelationPerson] }>()

const { t } = useI18n()
const {
  contacts, followers, following, blocked, unreadByPeer,
  followBack, unfollow, removeContact, block, unblock, markPeerRead
} = useCommunityContacts()
const { isOnline } = useDmPresence()

const list = computed<RelationPerson[]>(() => {
  if (props.kind === 'contacts') return contacts.value
  if (props.kind === 'followers') return followers.value
  if (props.kind === 'following') return following.value
  return blocked.value
})

const emptyText = computed(() => {
  if (props.kind === 'contacts') return t('account.messages.emptyContacts')
  if (props.kind === 'followers') return t('account.messages.emptyFollowers')
  if (props.kind === 'following') return t('account.messages.emptyFollowing')
  return t('account.messages.emptyBlocked')
})

function personName(person: RelationPerson): string {
  return person.display_name || person.username || t('account.messages.unnamed')
}

/** A contact IS a mutual follow, so the Contacts tab is all-true and the other
 *  tabs are mixed — the same row can be a contact seen from the Followers side. */
function isMutual(person: RelationPerson): boolean {
  return person.followedByViewer && person.followsViewer
}

function menuFor(person: RelationPerson) {
  const first: { label: string, icon: string, onSelect: () => void }[] = []
  if (props.kind === 'contacts') {
    first.push({ label: t('account.messages.removeContact'), icon: 'i-lucide-user-minus', onSelect: () => onRemove(person) })
  } else if (props.kind === 'following') {
    first.push({ label: t('account.messages.unfollow'), icon: 'i-lucide-user-minus', onSelect: () => onUnfollow(person) })
  } else if (props.kind === 'followers' && person.followedByViewer) {
    first.push({ label: t('account.messages.unfollow'), icon: 'i-lucide-user-minus', onSelect: () => onUnfollow(person) })
  }
  return [
    first,
    [{ label: t('account.messages.block'), icon: 'i-lucide-shield-ban', color: 'error' as const, onSelect: () => onBlock(person) }]
  ]
}

async function onRemove(person: RelationPerson) {
  const { error } = await removeContact(person)
  if (error) notify({ level: 'error', title: t('account.messages.actionFailed') })
}
async function onUnfollow(person: RelationPerson) {
  const { error } = await unfollow(person)
  if (error) notify({ level: 'error', title: t('account.messages.actionFailed') })
}
async function onFollowBack(person: RelationPerson) {
  const { error } = await followBack(person)
  if (error) notify({ level: 'error', title: t('account.messages.actionFailed') })
}
async function onBlock(person: RelationPerson) {
  const { error } = await block(person)
  if (error) notify({ level: 'error', title: t('account.messages.actionFailed') })
}
async function onUnblock(person: RelationPerson) {
  const { error } = await unblock(person)
  if (error) notify({ level: 'error', title: t('account.messages.actionFailed') })
}

function openChat(person: RelationPerson) {
  if (!canDm(person)) return
  markPeerRead(person.id)
  emit('open', person)
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto">
    <p v-if="!list.length" class="p-6 text-center text-sm text-dimmed">{{ emptyText }}</p>

    <ul v-else class="flex flex-col">
      <li
        v-for="person in list"
        :key="person.id"
        class="flex items-center gap-2.5 border-b border-default px-3 py-2.5"
      >
        <div class="relative shrink-0" :class="isOnline(person.id) ? 'dm-online-ring' : ''">
          <component :is="person.username ? 'NuxtLink' : 'div'" :to="person.username ? `/${person.username}` : undefined" class="block rounded-full">
            <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
          </component>
          <span
            v-if="isOnline(person.id)"
            class="dm-online-dot pointer-events-none absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-default"
          />
          <span
            v-else-if="kind !== 'blocked' && unreadByPeer[person.id]"
            class="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-default"
          />
        </div>

        <div class="min-w-0 flex-1 leading-tight">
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
          <CommunityContactTagChips
            v-if="kind !== 'blocked'"
            :contact-id="person.id"
            :max="3"
            class="mt-1"
          />
        </div>

        <!-- Blocked view: unblock only -->
        <UButton
          v-if="kind === 'blocked'"
          :label="t('account.messages.unblock')"
          icon="i-lucide-shield-check"
          color="neutral"
          variant="subtle"
          size="3xs"
          @click="onUnblock(person)"
        />

        <template v-else>
          <!-- Follow back (followers you don't follow yet) -->
          <UButton
            v-if="kind === 'followers' && !person.followedByViewer"
            :label="t('account.messages.follow')"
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
            class="dm-glow"
            :aria-label="t('account.messages.open')"
            @click="openChat(person)"
          />
          <UTooltip v-else :text="t('account.messages.needsMutualShort')">
            <UButton
              icon="i-lucide-message-circle-off"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              disabled
              :aria-label="t('account.messages.unavailable')"
            />
          </UTooltip>

          <!-- Tagging needs a mutual follow, which is exactly what a contact is.
               Non-mutual rows still show the control, disabled with the reason —
               that is where the rule is easiest to learn. -->
          <CommunityContactTagMenu
            :contact-id="person.id"
            :is-contact="isMutual(person)"
            :name="personName(person)"
            icon-only
            size="xs"
          />

          <UDropdownMenu :items="menuFor(person)" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-ellipsis-vertical"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('account.messages.moreActions', { name: personName(person) })"
            />
          </UDropdownMenu>
        </template>
      </li>
    </ul>
  </div>
</template>
