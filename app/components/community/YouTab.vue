<script setup lang="ts">
// The viewer's own corner of the Community panel — and it is the same profile
// the world sees: AccountProfileSurface renders the public hero and the public
// tab set (Posts / Widgets / Activity / Dashboards / Boards / Replies / Likes)
// at panel scale, so what you look at here is what a visitor looks at on
// /<username>. On top of that it carries the three owner surfaces that have no
// public equivalent: the answer Inbox, connection Requests and Saved links.
//
// The hero's Edit expands the owner profile editor IN PLACE over the tab (the
// editable profile lives here — Account → Profile became Reputation), and the
// reputation strip sits under the hero. Signed out it's a sign-in prompt (this
// tab is inherently yours).
import type { ProfileTab } from '~/utils/profile/tabs'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()

const profile = computed(() => auth.profile.value)

// In-place profile editor (banner/avatar/bio/username…): takes over the tab,
// collapsing back when the form saves or cancels.
const editingProfile = ref(false)

const tab = ref<ProfileTab>('posts')

// A notification row (or any other surface) can point straight at a section —
// answering a connection request from the dock shouldn't land on the feed and
// leave the user to find the tab. 'feed' is the old name of the Posts tab.
const { youSectionRequest, clearYouSectionRequest } = useCommunity()
watch(youSectionRequest, (request) => {
  if (!request) return
  tab.value = request.section === 'feed' ? 'posts' : request.section
  editingProfile.value = false
  clearYouSectionRequest()
}, { immediate: true })
</script>

<template>
  <div
    v-if="!auth.isAuthenticated.value"
    class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
  >
    <UIcon name="i-lucide-circle-user" class="size-8 text-dimmed" />
    <p class="text-sm font-medium text-muted">{{ t('community.you.signedOutTitle') }}</p>
    <p class="max-w-xs text-xs text-dimmed">{{ t('community.you.signedOutBody') }}</p>
    <UButton
      size="xs"
      color="primary"
      :label="t('community.you.signIn')"
      @click="openAuth('email')"
    />
  </div>

  <div v-else class="flex h-full min-h-0 flex-col">
    <!-- Editing takes the whole panel: the form gets the room and the focus. -->
    <div v-if="editingProfile" class="min-h-0 flex-1 overflow-y-auto p-2">
      <AccountProfileEditor @close="editingProfile = false" />
    </div>

    <div v-else class="min-h-0 flex-1 overflow-y-auto">
      <AccountProfileSurface
        own
        variant="panel"
        :username="profile?.username ?? ''"
        :profile="profile"
        :tab="tab"
        @update:tab="tab = $event"
        @edit="editingProfile = true"
      >
        <!-- Reputation at a glance: level + points + earned badges. `inline` keeps
             the wall HERE — the Badges tab of this same surface — instead of sending
             the user off to the Account panel to read one badge. -->
        <template #under-hero>
          <div class="px-1 pt-1">
            <AccountReputationStrip inline @open-wall="tab = 'badges'" />
          </div>
        </template>
      </AccountProfileSurface>
    </div>
  </div>
</template>
