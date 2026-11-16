<script setup lang="ts">
// Add / invite / share bar for the Messages people lists (Friends · Followers ·
// Following). It is the old Contacts tab's "add a contact" half: look someone up by
// @username (opens the connection-request modal), invite by email, or share your
// own profile link. The tag-grouped address book half lives in MessagesRelations.
import { notify } from '~/utils/notify'
import { publicProfileUrl } from '~/utils/profile/publicUrl'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const people = useCommunityPeople()

const query = ref('')
const lookingUp = ref(false)
const addOpen = ref(false)
const connectOpen = ref(false)
const connectTarget = ref<CommunityPerson | null>(null)
const searchHits = ref<CommunityPerson[]>([])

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

onMounted(async () => {
  if (!auth.profile.value) await auth.loadProfile()
})

function inviteByEmail(email: string) {
  if (!import.meta.client) return
  const url = shareUrl.value || window.location.origin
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

  if (EMAIL_RE.test(raw)) {
    inviteByEmail(raw)
    return
  }

  const handle = raw.replace(/^@+/, '')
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

function cancel() {
  addOpen.value = false
  query.value = ''
  searchHits.value = []
}
</script>

<template>
  <div class="flex flex-col gap-2 border-b border-default px-3 py-2">
    <div class="flex items-center justify-between gap-2">
      <p class="min-w-0 truncate text-[11px] text-dimmed">{{ t('account.contacts.subheading') }}</p>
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
            :color="addOpen ? 'primary' : 'neutral'"
            :variant="addOpen ? 'soft' : 'ghost'"
            size="xs"
            square
            :aria-label="t('account.contacts.addAction')"
            @click="addOpen ? cancel() : (addOpen = true)"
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
      <p class="text-[11px] leading-relaxed text-dimmed">{{ t('account.contacts.addHint') }}</p>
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
        <UButton :label="t('account.contacts.cancel')" color="neutral" variant="ghost" size="xs" @click="cancel" />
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

    <CommunityConnectionRequestModal
      v-model:open="connectOpen"
      :profile-id="connectTarget?.id ?? null"
      :name="connectTarget ? personName(connectTarget) : ''"
      :username="connectTarget?.username"
      :avatar-url="connectTarget?.avatar_url"
    />
  </div>
</template>
