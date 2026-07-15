<script setup lang="ts">
// Account → Profile. Signed out: a prompt to sign in. Signed in: the same public
// profile/feed page rendered in owner-edit mode.
const auth = useAuth()

onMounted(() => {
  if (auth.isAuthenticated.value && !auth.profile.value) void auth.loadProfile()
})
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <AccountProfileSearch class="shrink-0" />
    <!-- Signed out: the full sign-in pitch -->
    <AccountSignInBenefits v-if="!auth.isAuthenticated.value" compact class="p-1" />

    <!-- Signed in: public profile surface with owner edit controls. -->
    <AccountPublicProfile v-else editable panel />
  </div>
</template>
