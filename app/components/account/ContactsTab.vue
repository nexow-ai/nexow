<script setup lang="ts">
// Account → Contacts: the owner's private address book of friends, grouped by
// the tags they chose (Close, Family, Work, …). Empty state offers share-profile
// and invite-by-username/email so the first friends are one gesture away.
import { notify } from '~/utils/notify'
import {
  FRIEND_TAGS,
  friendTagIcon,
  friendTagLabel,
  friendTagStyle
} from '~/utils/community/friendTags'
import { publicProfileUrl } from '~/utils/profile/publicUrl'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'

interface ContactSection {
  key: string
  label: string
  icon: string
  tint: string
  text: string
  people: RelationPerson[]
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const friendsStore = useCommunityFriends()
const friendTags = useFriendTags()
const people = useCommunityPeople()
const { openMessagesWith } = useMessagesPopup()
useConnectionRequestsLive()

const query = ref('')
const lookingUp = ref(false)
const addOpen = ref(false)
const filterTag = ref<string | null>(null)

const connectOpen = ref(false)
const connectTarget = ref<CommunityPerson | null>(null)
const searchHits = ref<CommunityPerson[]>([])

const loading = computed(() => friendsStore.loading.value || friendTags.loading.value)
const friends = computed(() => friendsStore.friends.value)
const isEmpty = computed(() => !loading.value && friends.value.length === 0)

const shareUrl = computed(() => {
  const username = auth.profile.value?.username
  return username ? publicProfileUrl(username) : ''
})
const shareText = computed(() => {
  const p = auth.profile.value
  if (!p) return t('account.contacts.shareFallback')
  const name = p.display_name || p.username || ''
  return t('community.share.profileTitle', {
    name: p.username ? `${name} (@${p.username})` : name
  })
})

function personName(person: Pick<RelationPerson, 'display_name' | 'username'>): string {
  return person.display_name || person.username || t('account.messages.unnamed')
}

const sections = computed<ContactSection[]>(() => {
  const list = friends.value
  if (!list.length) return []

  const byId = new Map(list.map((p) => [p.id, p]))
  const claimed = new Set<string>()
  const out: ContactSection[] = []

  for (const tag of FRIEND_TAGS) {
    const ids = friendTags.friendIdsWithTag(tag)
    const peopleInTag = ids
      .map((id) => byId.get(id))
      .filter((p): p is RelationPerson => !!p)
    if (!peopleInTag.length) continue
    for (const p of peopleInTag) claimed.add(p.id)
    const style = friendTagStyle(tag)
    out.push({
      key: tag,
      label: friendTagLabel(tag, t),
      icon: friendTagIcon(tag),
      tint: style.tint,
      text: style.text,
      people: peopleInTag
    })
  }

  // Unknown custom slugs the viewer somehow still carries.
  for (const tag of friendTags.usedTags.value) {
    if ((FRIEND_TAGS as readonly string[]).includes(tag)) continue
    const ids = friendTags.friendIdsWithTag(tag)
    const peopleInTag = ids
      .map((id) => byId.get(id))
      .filter((p): p is RelationPerson => !!p)
    if (!peopleInTag.length) continue
    for (const p of peopleInTag) claimed.add(p.id)
    const style = friendTagStyle(tag)
    out.push({
      key: tag,
      label: friendTagLabel(tag, t),
      icon: friendTagIcon(tag),
      tint: style.tint,
      text: style.text,
      people: peopleInTag
    })
  }

  const untagged = list.filter((p) => !claimed.has(p.id))
  if (untagged.length) {
    // When nobody has been tagged yet, this IS the whole book — call it Friends
    // rather than "Untagged", which only makes sense next to tagged groups.
    const hasTaggedGroups = out.length > 0
    out.push({
      key: 'untagged',
      label: hasTaggedGroups ? t('account.contacts.untagged') : t('account.contacts.friendsGroup'),
      icon: hasTaggedGroups ? 'i-lucide-users' : 'i-lucide-heart-handshake',
      tint: hasTaggedGroups
        ? 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-300'
        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
      text: hasTaggedGroups ? 'text-muted' : 'text-emerald-600 dark:text-emerald-400',
      people: untagged
    })
  }

  if (filterTag.value) {
    return out.filter((s) => s.key === filterTag.value)
  }
  return out
})

const filterChips = computed(() => {
  const chips: { value: string | null, label: string, icon: string, count: number, tint: string }[] = [
    {
      value: null,
      label: t('community.friendTags.allFriends'),
      icon: 'i-lucide-layout-grid',
      count: friends.value.length,
      tint: 'bg-primary/15 text-primary'
    }
  ]
  for (const tag of friendTags.usedTags.value) {
    const style = friendTagStyle(tag)
    chips.push({
      value: tag,
      label: friendTagLabel(tag, t),
      icon: friendTagIcon(tag),
      count: friendTags.countsByTag.value[tag] ?? 0,
      tint: style.tint
    })
  }
  const untaggedCount = friends.value.filter((p) => !friendTags.tagsFor(p.id).length).length
  if (untaggedCount > 0) {
    chips.push({
      value: 'untagged',
      label: t('account.contacts.untagged'),
      icon: 'i-lucide-users',
      count: untaggedCount,
      tint: 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-300'
    })
  }
  return chips
})

onMounted(async () => {
  await Promise.all([
    friendsStore.loadFriends(),
    friendTags.ensureLoaded()
  ])
  // Tags are refcounted; friends realtime is owned by Community → Messages.
  friendTags.startRealtime()
  if (!auth.profile.value) await auth.loadProfile()
})

onBeforeUnmount(() => {
  friendTags.stopRealtime()
})

function isEmail(value: string): boolean {
  return EMAIL_RE.test(value)
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '')
}

async function inviteByEmail(email: string) {
  if (!import.meta.client) return
  const url = shareUrl.value || (import.meta.client ? window.location.origin : '')
  const subject = t('account.contacts.inviteSubject')
  const body = t('account.contacts.inviteBody', { url })
  window.location.href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
  notify({ level: 'success', title: t('account.contacts.inviteOpened') })
  query.value = ''
  addOpen.value = false
}

function openConnect(person: CommunityPerson) {
  if (person.relation === 'self') {
    notify({ level: 'info', title: t('account.contacts.thatsYou') })
    return
  }
  if (person.relation === 'friend') {
    notify({ level: 'info', title: t('account.contacts.alreadyFriend', { name: personName(person) }) })
    return
  }
  connectTarget.value = person
  connectOpen.value = true
  searchHits.value = []
  query.value = ''
  addOpen.value = false
}

async function submitAdd() {
  const raw = query.value.trim()
  if (!raw || lookingUp.value) return

  if (isEmail(raw)) {
    await inviteByEmail(raw)
    return
  }

  const handle = normalizeHandle(raw)
  if (handle.length < 2) {
    notify({ level: 'error', title: t('account.contacts.queryTooShort') })
    return
  }

  lookingUp.value = true
  searchHits.value = []
  try {
    people.query.value = handle
    await people.search()
    const hits = people.results.value.filter((p) => p.relation !== 'self')
    if (!hits.length) {
      notify({ level: 'error', title: t('account.contacts.notFound', { query: handle }) })
      return
    }
    if (hits.length === 1) {
      openConnect(hits[0]!)
      return
    }
    searchHits.value = hits.slice(0, 6)
  } finally {
    lookingUp.value = false
  }
}

async function removeFriend(person: RelationPerson) {
  const { error } = await friendsStore.removeFriend(person)
  if (error) notify({ level: 'error', title: t('account.messages.actionFailed') })
}

function openDm(person: RelationPerson) {
  openMessagesWith({
    id: person.id,
    username: person.username,
    display_name: person.display_name,
    avatar_url: person.avatar_url
  })
}
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <!-- Empty: animated invite surface -->
    <div
      v-if="isEmpty"
      class="flex flex-col items-center gap-4 px-2 pb-4 pt-2 text-center"
    >
      <AccountContactsEmptyArt class="mt-1" />
      <div class="space-y-1.5">
        <h2 class="text-base font-semibold text-highlighted">
          {{ t('account.contacts.emptyTitle') }}
        </h2>
        <p class="mx-auto max-w-[16rem] text-xs leading-relaxed text-muted">
          {{ t('account.contacts.emptyBody') }}
        </p>
      </div>

      <div class="flex w-full max-w-[18rem] flex-col gap-2">
        <CommunityShareMenu
          v-if="shareUrl"
          :url="shareUrl"
          :text="shareText"
          :title="shareText"
          :copied-title="t('account.profile.publicLinkCopied')"
          color="primary"
          variant="soft"
          size="sm"
        >
          <UButton
            icon="i-lucide-share-2"
            :label="t('account.contacts.shareProfile')"
            color="primary"
            variant="soft"
            size="sm"
            block
          />
        </CommunityShareMenu>
        <p v-else class="text-[11px] text-dimmed">
          {{ t('account.contacts.needUsername') }}
        </p>

        <form class="flex w-full flex-col gap-2" @submit.prevent="submitAdd">
          <UInput
            v-model="query"
            :placeholder="t('account.contacts.addPlaceholder')"
            icon="i-lucide-user-round-plus"
            size="sm"
            autocomplete="off"
            :ui="{ root: 'w-full' }"
          />
          <UButton
            type="submit"
            :label="t('account.contacts.addAction')"
            icon="i-lucide-send"
            color="primary"
            size="sm"
            block
            :loading="lookingUp"
            :disabled="!query.trim()"
          />
        </form>
        <p class="text-[11px] leading-relaxed text-dimmed">
          {{ t('account.contacts.addHint') }}
        </p>
      </div>

      <ul v-if="searchHits.length" class="w-full max-w-[18rem] divide-y divide-default rounded-lg border border-default text-left">
        <li v-for="person in searchHits" :key="person.id">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition hover:bg-elevated"
            @click="openConnect(person)"
          >
            <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-highlighted">{{ personName(person) }}</span>
              <span v-if="person.username" class="block truncate text-[11px] text-dimmed">@{{ person.username }}</span>
            </span>
            <UIcon name="i-lucide-user-round-plus" class="size-4 shrink-0 text-primary" />
          </button>
        </li>
      </ul>
    </div>

    <!-- Populated: tag-grouped address book -->
    <template v-else>
      <div class="flex items-start justify-between gap-2 px-0.5">
        <div class="min-w-0">
          <p class="text-sm font-semibold text-highlighted">
            {{ t('account.contacts.heading', { count: friends.length }) }}
          </p>
          <p class="text-[11px] text-dimmed">
            {{ t('account.contacts.subheading') }}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <CommunityShareMenu
            v-if="shareUrl"
            :url="shareUrl"
            :text="shareText"
            :title="shareText"
            :copied-title="t('account.profile.publicLinkCopied')"
            color="neutral"
            variant="ghost"
            size="xs"
          />
          <UTooltip :text="t('account.contacts.addAction')">
            <UButton
              icon="i-lucide-user-round-plus"
              color="primary"
              variant="soft"
              size="xs"
              square
              :aria-label="t('account.contacts.addAction')"
              @click="addOpen = !addOpen"
            />
          </UTooltip>
        </div>
      </div>

      <form
        v-if="addOpen"
        class="flex flex-col gap-2 rounded-lg border border-default bg-elevated/40 p-2.5"
        @submit.prevent="submitAdd"
      >
        <UInput
          v-model="query"
          :placeholder="t('account.contacts.addPlaceholder')"
          icon="i-lucide-user-round-plus"
          size="sm"
          autocomplete="off"
        />
        <div class="flex gap-1.5">
          <UButton
            type="submit"
            :label="t('account.contacts.addAction')"
            icon="i-lucide-send"
            color="primary"
            size="xs"
            :loading="lookingUp"
            :disabled="!query.trim()"
          />
          <UButton
            :label="t('account.contacts.cancel')"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="addOpen = false; query = ''; searchHits = []"
          />
        </div>
        <ul v-if="searchHits.length" class="divide-y divide-default rounded-md border border-default">
          <li v-for="person in searchHits" :key="person.id">
            <button
              type="button"
              class="flex w-full items-center gap-2 px-2.5 py-2 text-left transition hover:bg-elevated"
              @click="openConnect(person)"
            >
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="xs" />
              <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">
                {{ personName(person) }}
                <span v-if="person.username" class="text-dimmed"> @{{ person.username }}</span>
              </span>
            </button>
          </li>
        </ul>
      </form>

      <!-- Tag filter chips -->
      <div
        v-if="filterChips.length > 1"
        class="flex flex-wrap gap-1.5"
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

      <div v-if="loading && !friends.length" class="space-y-3 px-1 py-4">
        <USkeleton class="h-4 w-24" />
        <USkeleton class="h-12 w-full" />
        <USkeleton class="h-12 w-full" />
      </div>

      <div v-else class="flex flex-col gap-4">
        <section
          v-for="section in sections"
          :key="section.key"
          class="min-w-0"
        >
          <header class="mb-1.5 flex items-center gap-2 px-0.5">
            <span
              class="inline-flex size-6 items-center justify-center rounded-md"
              :class="section.tint"
            >
              <UIcon :name="section.icon" class="size-3.5" />
            </span>
            <h3 class="text-[11px] font-semibold uppercase tracking-wide" :class="section.text">
              {{ section.label }}
            </h3>
            <span class="text-[11px] text-dimmed">{{ section.people.length }}</span>
          </header>

          <ul class="overflow-hidden rounded-lg border border-default">
            <li
              v-for="(person, index) in section.people"
              :key="`${section.key}-${person.id}`"
              class="flex items-center gap-2.5 px-3 py-2.5"
              :class="index > 0 ? 'border-t border-default' : ''"
            >
              <component
                :is="person.username ? 'NuxtLink' : 'div'"
                :to="person.username ? `/${person.username}` : undefined"
                class="shrink-0 rounded-full"
              >
                <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
              </component>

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
                  :friend-id="person.id"
                  :max="4"
                  class="mt-1"
                />
              </div>

              <UTooltip :text="t('account.contacts.message')">
                <UButton
                  icon="i-lucide-message-circle"
                  color="primary"
                  variant="ghost"
                  size="xs"
                  square
                  :aria-label="t('account.contacts.message')"
                  @click="openDm(person)"
                />
              </UTooltip>

              <CommunityFriendTagMenu
                :friend-id="person.id"
                is-friend
                :name="personName(person)"
                icon-only
                size="xs"
              />

              <UDropdownMenu
                :items="[[
                  {
                    label: t('account.messages.removeFriend'),
                    icon: 'i-lucide-user-minus',
                    onSelect: () => removeFriend(person)
                  }
                ]]"
                :content="{ align: 'end' }"
              >
                <UButton
                  icon="i-lucide-ellipsis-vertical"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  square
                  :aria-label="t('account.messages.moreActions', { name: personName(person) })"
                />
              </UDropdownMenu>
            </li>
          </ul>
        </section>

        <p
          v-if="!sections.length && friends.length"
          class="px-2 py-6 text-center text-sm text-dimmed"
        >
          {{ t('account.contacts.noMatch') }}
        </p>
      </div>
    </template>

    <CommunityConnectionRequestModal
      v-model:open="connectOpen"
      :profile-id="connectTarget?.id ?? null"
      :name="connectTarget ? personName(connectTarget) : ''"
      :username="connectTarget?.username"
      :avatar-url="connectTarget?.avatar_url"
    />
  </div>
</template>
