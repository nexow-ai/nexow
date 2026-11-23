<script setup lang="ts">
// The context column's answer for a signed-out reader: every rail it normally holds
// (people to follow, live posts) is personal and comes back empty, which left a blank
// column beside the feed. One card instead, with the one action that fills it.
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
</script>

<template>
  <ClientOnly>
    <div v-if="!auth.isAuthenticated.value" class="mx-3 flex flex-col gap-2 rounded-2xl border border-default bg-elevated/40 p-4" data-testid="community-join-card">
      <span class="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <UIcon name="i-lucide-users" class="size-5" />
      </span>
      <p class="text-sm font-semibold text-highlighted">{{ t('community.join.title') }}</p>
      <p class="text-xs leading-5 text-muted">{{ t('community.join.body') }}</p>
      <UButton icon="i-lucide-user-plus" color="primary" size="sm" class="mt-1 self-start" @click="openAuth('email')">
        {{ t('account.profile.signUp') }}
      </UButton>
    </div>
  </ClientOnly>
</template>
