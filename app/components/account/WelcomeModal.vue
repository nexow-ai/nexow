<script setup lang="ts">
// First-run welcome. Pitches what an account unlocks (SignInBenefits) while being
// upfront that Nexow also runs fully local with your own keys. Shows once for
// signed-out newcomers; dismissing (button, X or backdrop) remembers it.
const { open, seen, dismiss } = useWelcome()
const auth = useAuth()
const { openAuth } = useAuthModal()

onMounted(() => {
  if (!seen.value && !auth.isAuthenticated.value) open.value = true
})

// Any close path (X / backdrop / Esc) counts as "seen".
function onOpenChange(v: boolean) {
  if (!v) dismiss()
}

function createAccount() {
  dismiss()
  openAuth('email')
}
</script>

<template>
  <UModal
    :open="open"
    :title="$t('account.welcome.title')"
    :description="$t('account.welcome.intro')"
    @update:open="onOpenChange"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <AccountSignInBenefits :show-cta="false" compact />

        <!-- Local-first reassurance -->
        <div class="flex items-start gap-2.5 rounded-xl border border-default bg-muted p-3">
          <UIcon name="i-lucide-shield-check" class="mt-0.5 size-5 shrink-0 text-primary" />
          <p class="text-xs leading-snug text-muted">{{ $t('account.welcome.localNote') }}</p>
        </div>

        <!-- Actions -->
        <div class="flex flex-col gap-2">
          <UButton
            :label="$t('account.welcome.createAccount')"
            icon="i-lucide-sparkles"
            color="primary"
            size="md"
            block
            @click="createAccount"
          />
          <UButton
            :label="$t('account.welcome.continueLocal')"
            icon="i-lucide-monitor"
            color="neutral"
            variant="subtle"
            size="md"
            block
            @click="dismiss"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
