<script setup lang="ts">
// Full-screen branded overlay shown while switching accounts (or finishing an
// add-account reload). Driven by useAccounts().switching — the label survives
// the reload via sessionStorage so the transition feels continuous.
//
// On reload, spa-loading-template.html paints a matching lightweight boot
// overlay (#nexow-account-switch-boot) instead of the full Nexow splash; we
// remove that node once Vue has mounted this component.
const { t } = useI18n()
const { switching } = useAccounts()

const label = computed(() => switching.value)

onMounted(() => {
  // Hand off from the inline boot overlay painted by spa-loading-template.html.
  requestAnimationFrame(() => {
    document.getElementById('nexow-account-switch-boot')?.remove()
  })
})
</script>

<template>
  <Teleport to="body">
    <Transition name="account-switch">
      <div
        v-if="label"
        class="pointer-events-auto fixed inset-0 z-[2147483000] flex flex-col items-center justify-center gap-4 bg-default/90 backdrop-blur-md"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <div class="relative flex size-14 items-center justify-center">
          <span class="absolute inset-0 animate-ping rounded-full bg-primary/20" />
          <UIcon name="i-lucide-circle-user" class="relative size-8 text-primary" />
        </div>
        <p class="text-sm font-medium text-highlighted">
          {{ t('account.switcher.switchingTo', { account: label }) }}
        </p>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.account-switch-enter-active,
.account-switch-leave-active {
  transition: opacity 0.2s ease;
}
.account-switch-enter-from,
.account-switch-leave-to {
  opacity: 0;
}
</style>
