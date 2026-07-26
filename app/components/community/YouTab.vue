<script setup lang="ts">
// The viewer's own corner of the Community panel. Signed out it's a sign-in
// prompt (reads are public, this tab is inherently yours); signed in it shows
// your public profile. Moodboards land here next.
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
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
  <div v-else class="h-full min-h-0 overflow-y-auto">
    <AccountPublicProfile editable panel />
  </div>
</template>
