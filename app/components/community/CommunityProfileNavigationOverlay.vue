<script setup lang="ts">
const route = useRoute()
const { profileNavigation, clearProfileNavigation } = useCommunity()
const { t } = useI18n({ useScope: 'global' })

const pending = computed(() => profileNavigation.pending.value)
const handle = computed(() => profileNavigation.handle.value)
const targetPath = computed(() => handle.value ? `/${encodeURIComponent(handle.value)}` : null)

watch(
  () => route.path,
  (path) => {
    if (!pending.value || !targetPath.value) return
    if (import.meta.client && path === targetPath.value) window.setTimeout(clearProfileNavigation, 120)
  },
  { flush: 'post' }
)
</script>

<template>
  <Transition
    enter-active-class="transition duration-150 ease-out"
    enter-from-class="opacity-0"
    enter-to-class="opacity-100"
    leave-active-class="transition duration-100 ease-in"
    leave-from-class="opacity-100"
    leave-to-class="opacity-0"
  >
    <div
      v-if="pending"
      class="fixed inset-0 z-[70] flex items-center justify-center bg-default/90 px-6 text-center backdrop-blur-sm"
      role="status"
      aria-live="polite"
    >
      <div class="absolute left-0 right-0 top-0 h-1 overflow-hidden bg-primary/10">
        <div class="community-profile-loading-bar h-full w-1/3 bg-primary" />
      </div>
      <div class="flex flex-col items-center gap-3">
        <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        </div>
        <div class="space-y-1">
          <p class="text-sm font-semibold text-highlighted">
            {{ t('community.navigation.openingProfile') }}
          </p>
          <p v-if="handle" class="text-xs text-muted">
            @{{ handle }}
          </p>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.community-profile-loading-bar {
  animation: community-profile-loading 1s ease-in-out infinite;
}

@keyframes community-profile-loading {
  0% {
    transform: translateX(-100%);
  }

  100% {
    transform: translateX(300%);
  }
}
</style>
