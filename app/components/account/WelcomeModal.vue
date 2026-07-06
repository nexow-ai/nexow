<script setup lang="ts">
// First-run welcome. Hosts the immersive WelcomeExperience inside UModal's #content
// slot (so we own the whole dark surface — no default header/body chrome). Shows
// once for signed-out newcomers; any close path (button, backdrop, Esc) remembers.
const { open, seen, dismiss } = useWelcome()
const auth = useAuth()
const { openAuth } = useAuthModal()

onMounted(() => {
  if (!seen.value && !auth.isAuthenticated.value) open.value = true
})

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
    :close="false"
    scrollable
    :ui="{
      overlay: 'bg-black/80 backdrop-blur-sm',
      content: 'w-[calc(100vw-2rem)] max-w-2xl p-0 rounded-3xl ring-1 ring-white/10 bg-[#06070e] shadow-2xl overflow-hidden'
    }"
    @update:open="onOpenChange"
  >
    <template #content>
      <AccountWelcomeExperience @create="createAccount" @dismiss="dismiss" />
    </template>
  </UModal>
</template>
