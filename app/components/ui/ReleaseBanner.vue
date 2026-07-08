<script setup lang="ts">
// Static, dismissible release highlights — a larger toast pinned above the
// bottom-left notifier. Surfaces once per version until closed; no auto-dismiss.
const { visible, notes, dismiss, appVersion } = useReleaseBanner()
const { t } = useI18n()
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-300 ease-out"
      enter-from-class="translate-y-3 opacity-0"
      enter-to-class="translate-y-0 opacity-100"
      leave-active-class="transition duration-200 ease-in"
      leave-from-class="translate-y-0 opacity-100"
      leave-to-class="translate-y-3 opacity-0"
    >
      <aside
        v-if="visible && notes"
        role="status"
        aria-live="polite"
        class="release-banner pointer-events-auto fixed bottom-20 left-4 z-[60] w-[min(calc(100vw-2rem),24rem)] overflow-hidden rounded-2xl border border-primary/25 bg-default/95 shadow-xl ring-1 ring-primary/10 backdrop-blur-md"
      >
        <div class="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />

        <div class="flex items-start gap-3 p-4">
          <span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <UIcon name="i-lucide-sparkles" class="size-5" />
          </span>

          <div class="min-w-0 flex-1">
            <div class="flex items-start justify-between gap-2">
              <p class="text-sm font-semibold tracking-tight text-highlighted">
                {{ t('release.title', { version: appVersion }) }}
              </p>
              <UButton
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                size="2xs"
                square
                :aria-label="t('release.close')"
                class="shrink-0 -mt-0.5 -mr-1"
                @click="dismiss"
              />
            </div>

            <ul class="mt-2.5 flex flex-col gap-2">
              <li
                v-for="feature in notes.features"
                :key="feature.key"
                class="flex items-start gap-2.5"
              >
                <UIcon :name="feature.icon" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span class="text-xs leading-snug text-muted">{{ t(`release.features.${feature.key}`) }}</span>
              </li>
            </ul>

            <div class="mt-3 flex items-center justify-between gap-2 border-t border-default pt-2.5">
              <NuxtLink
                to="/docs/changelog"
                class="inline-flex items-center gap-1 text-[11px] font-medium text-primary transition-colors hover:text-primary/80"
                @click="dismiss"
              >
                <UIcon name="i-lucide-scroll-text" class="size-3" />
                {{ t('release.changelog') }}
              </NuxtLink>
              <UButton
                :label="t('release.close')"
                color="primary"
                variant="soft"
                size="2xs"
                @click="dismiss"
              />
            </div>
          </div>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<style scoped>
.release-banner {
  box-shadow:
    0 22px 50px -24px color-mix(in oklch, var(--ui-primary) 55%, transparent),
    0 8px 24px -12px rgb(0 0 0 / 0.35);
}
</style>
