<script setup lang="ts">
// Account → Profile: the viewer's own profile surface — the same public hero and
// tab set the world sees on /<username>, plus owner-only Inbox / Requests / Saved /
// Badges, and the in-place profile editor. Signed out it's a sign-in prompt.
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
// answering a connection request from the dock shouldn't land on Posts and leave
// the user to find the tab. 'feed' is the old name of the Posts tab.
const { profileSectionRequest, clearProfileSectionRequest } = useAccount()
watch(profileSectionRequest, (request) => {
  if (!request) return
  tab.value = request.section === 'feed' ? 'posts' : request.section
  editingProfile.value = false
  clearProfileSectionRequest()
}, { immediate: true })
</script>

<template>
  <div
    v-if="!auth.isAuthenticated.value"
    class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
  >
    <UIcon name="i-lucide-circle-user" class="size-8 text-dimmed" />
    <p class="text-sm font-medium text-muted">{{ t('account.profileTab.signedOutTitle') }}</p>
    <p class="max-w-xs text-xs text-dimmed">{{ t('account.profileTab.signedOutBody') }}</p>
    <UButton
      size="xs"
      color="primary"
      :label="t('account.profileTab.signIn')"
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
             the user off to the Reputation tab to read one badge. -->
        <template #under-hero>
          <div class="px-1 pt-1">
            <AccountReputationStrip inline @open-wall="tab = 'badges'" />
          </div>
        </template>
      </AccountProfileSurface>
    </div>
  </div>
</template>
