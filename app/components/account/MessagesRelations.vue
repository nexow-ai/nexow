<script setup lang="ts">
// One relation list for the Messages tab — Friends, Followers, Following, or the
// Blocked view — with per-row actions (follow-back, unfollow / remove, block /
// unblock) and a DM affordance. Opening a chat is delegated upward via `open`;
// the Messages tab owns the active thread. Rows show a live online dot and an
// unread pip so the list doubles as a people-first way into a conversation.
//
// The old Contacts tab lives here now: Friends is the tag-grouped address book
// (filter chips + one section per tag) and every non-blocked list carries the
// add / invite / share bar on top.
//
// DM availability follows the server rule (public.can_dm): you can message people
// who follow you. The Following tab therefore shows a hinted-disabled DM control.
import { notify } from '~/utils/notify'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityFriends'
import { useDmPresence } from '~/composables/community/useDmPresence'
import { FRIEND_TAGS, friendTagIcon, friendTagLabel, friendTagStyle } from '~/utils/community/friendTags'

const props = defineProps<{ kind: 'friends' | 'followers' | 'following' | 'blocked' }>()
const emit = defineEmits<{ open: [person: RelationPerson] }>()

const { t } = useI18n({ useScope: 'global' })
const {
  friends, followers, following, blocked, unreadByPeer,
  followBack, unfollow, removeFriend, block, unblock, markPeerRead
} = useCommunityFriends()
const { isOnline } = useDmPresence()

const list = computed<RelationPerson[]>(() => {
  if (props.kind === 'friends') return friends.value
  if (props.kind === 'followers') return followers.value
  if (props.kind === 'following') return following.value
  return blocked.value
})

// --- Friends: tag-grouped address book (was Account → Contacts) -----------------
interface RelationGroup {
  key: string
  label: string | null
  icon: string
  tint: string
  text: string
  people: RelationPerson[]
}

const friendTags = useFriendTags()
const filterTag = ref<string | null>(null)
const isFriends = computed(() => props.kind === 'friends')

onMounted(async () => {
  if (!isFriends.value) return
  await friendTags.ensureLoaded()
  // Tags are refcounted; the friends realtime itself is owned by the Messages host.
  friendTags.startRealtime()
})
onBeforeUnmount(() => { if (isFriends.value) friendTags.stopRealtime() })

const groups = computed<RelationGroup[]>(() => {
  const all = list.value
  if (!isFriends.value) {
    return [{ key: 'all', label: null, icon: '', tint: '', text: '', people: all }]
  }
  if (!all.length) return []

  const byId = new Map(all.map((p) => [p.id, p]))
  const claimed = new Set<string>()
  const out: RelationGroup[] = []
  const tags = [
    ...FRIEND_TAGS as readonly string[],
    ...friendTags.usedTags.value.filter((tag) => !(FRIEND_TAGS as readonly string[]).includes(tag))
  ]
  for (const tag of tags) {
    const inTag = friendTags.friendIdsWithTag(tag)
      .map((id) => byId.get(id))
      .filter((p): p is RelationPerson => !!p)
    if (!inTag.length) continue
    for (const p of inTag) claimed.add(p.id)
    const style = friendTagStyle(tag)
    out.push({ key: tag, label: friendTagLabel(tag, t), icon: friendTagIcon(tag), tint: style.tint, text: style.text, people: inTag })
  }
  const untagged = all.filter((p) => !claimed.has(p.id))
  if (untagged.length) {
    // Nobody tagged yet → this IS the whole book, so no header at all.
    const tagged = out.length > 0
    out.push({
      key: 'untagged',
      label: tagged ? t('account.contacts.untagged') : null,
      icon: 'i-lucide-users',
      tint: 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-300',
      text: 'text-muted',
      people: untagged
    })
  }
  return filterTag.value ? out.filter((g) => g.key === filterTag.value) : out
})

const filterChips = computed(() => {
  if (!isFriends.value) return []
  const chips: { value: string | null, label: string, icon: string, count: number, tint: string }[] = [
    { value: null, label: t('community.friendTags.allFriends'), icon: 'i-lucide-layout-grid', count: list.value.length, tint: 'bg-primary/15 text-primary' }
  ]
  for (const tag of friendTags.usedTags.value) {
    chips.push({ value: tag, label: friendTagLabel(tag, t), icon: friendTagIcon(tag), count: friendTags.countsByTag.value[tag] ?? 0, tint: friendTagStyle(tag).tint })
  }
  const untaggedCount = list.value.filter((p) => !friendTags.tagsFor(p.id).length).length
  if (untaggedCount > 0 && chips.length > 1) {
    chips.push({ value: 'untagged', label: t('account.contacts.untagged'), icon: 'i-lucide-users', count: untaggedCount, tint: 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-300' })
  }
  return chips
})

const emptyText = computed(() => {
  if (props.kind === 'friends') return t('account.messages.emptyFriends')
  if (props.kind === 'followers') return t('account.messages.emptyFollowers')
  if (props.kind === 'following') return t('account.messages.emptyFollowing')
  return t('account.messages.emptyBlocked')
})

function personName(person: RelationPerson): string {
  return person.display_name || person.username || t('account.messages.unnamed')
}

/** A friend IS a mutual follow, so the Friends tab is all-true and the other
 *  tabs are mixed — the same row can be a friend seen from the Followers side. */
function isMutual(person: RelationPerson): boolean {
  return person.followedByViewer && person.followsViewer
}

function menuFor(person: RelationPerson) {
  const first: { label: string, icon: string, onSelect: () => void }[] = []
  if (props.kind === 'friends') {
    first.push({ label: t('account.messages.removeFriend'), icon: 'i-lucide-user-minus', onSelect: () => onRemove(person) })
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
  const { error } = await removeFriend(person)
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
    <AccountContactsAddBar v-if="kind !== 'blocked'" />

    <!-- Friends: filter by tag -->
    <div
      v-if="filterChips.length > 1"
      class="flex flex-wrap gap-1.5 border-b border-default px-3 py-2"
      role="toolbar"
      :aria-label="t('community.friendTags.filterLabel')"
    >
      <button
        v-for="chip in filterChips"
        :key="String(chip.value)"
        type="button"
        class="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium transition"
        :class="filterTag === chip.value
          ? chip.tint + ' ring-1 ring-inset ring-current/20'
          : 'bg-elevated text-muted hover:text-highlighted'"
        :aria-pressed="filterTag === chip.value"
        @click="filterTag = chip.value"
      >
        <UIcon :name="chip.icon" class="size-3" />
        <span>{{ chip.label }}</span>
        <span class="opacity-70">{{ chip.count }}</span>
      </button>
    </div>

    <div v-if="!list.length && isFriends" class="flex flex-col items-center gap-3 px-4 py-6 text-center">
      <AccountContactsEmptyArt />
      <div class="space-y-1">
        <h2 class="text-sm font-semibold text-highlighted">{{ t('account.contacts.emptyTitle') }}</h2>
        <p class="mx-auto max-w-[16rem] text-xs leading-relaxed text-muted">{{ emptyText }}</p>
      </div>
    </div>
    <p v-else-if="!list.length" class="p-6 text-center text-sm text-dimmed">{{ emptyText }}</p>

    <template v-else>
      <section v-for="group in groups" :key="group.key" class="min-w-0">
        <header v-if="group.label" class="flex items-center gap-2 border-b border-default bg-elevated/30 px-3 py-1.5">
          <span class="inline-flex size-5 items-center justify-center rounded-md" :class="group.tint">
            <UIcon :name="group.icon" class="size-3" />
          </span>
          <h3 class="text-[11px] font-semibold uppercase tracking-wide" :class="group.text">{{ group.label }}</h3>
          <span class="text-[11px] text-dimmed">{{ group.people.length }}</span>
        </header>
        <ul class="flex flex-col">
      <li
        v-for="person in group.people"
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
          <CommunityFriendTagChips
            v-if="kind !== 'blocked'"
            :friend-id="person.id"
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

          <!-- Tagging needs a mutual follow, which is exactly what a friend is.
               Non-mutual rows still show the control, disabled with the reason —
               that is where the rule is easiest to learn. -->
          <CommunityFriendTagMenu
            :friend-id="person.id"
            :is-friend="isMutual(person)"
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
      </section>
    </template>
  </div>
</template>
