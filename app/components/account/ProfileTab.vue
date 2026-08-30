<script setup lang="ts">
// Account → Profile: the viewer's own profile surface — the same public hero and
// tab set the world sees on /<username>, plus the in-place profile editor and
// board creation. Owner-only surfaces (Inbox / Requests / Saved) live in
// Account → Inbox instead; badges live in the Reputation panel. Signed out it's
// a sign-in prompt.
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
// 'feed' is the only section left ('inbox'/'requests'/'saved' now live in
// Account → Inbox), kept as the old name of the Posts tab.
const { profileSectionRequest, clearProfileSectionRequest } = useAccount()
watch(profileSectionRequest, (request) => {
  if (!request) return
  tab.value = 'posts'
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
      />
    </div>
  </div>
</template>
