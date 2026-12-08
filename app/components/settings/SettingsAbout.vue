<script setup lang="ts">
// About / footer for the General tab: the live app version (read from
// runtimeConfig.public.appVersion, which Nuxt sources from package.json), a
// "Testnet" badge, and a shortcut to the shared "Report a bug" modal.
const { public: { appVersion } } = useRuntimeConfig()
const { show: showReportBug } = useReportBugModal()
</script>

<template>
  <section class="mb-1">
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('settings.general.report.title') }}</div>
    <div class="flex flex-col gap-2 px-1">
      <p class="text-xs text-dimmed">{{ $t('settings.general.report.hint') }}</p>
      <UButton
        :label="$t('settings.general.report.button')"
        icon="i-lucide-bug"
        size="xs"
        color="neutral"
        variant="subtle"
        class="w-fit"
        @click="showReportBug()"
      />
    </div>

    <!-- Version + Testnet footer -->
    <div class="mt-3 flex items-center justify-between border-t border-default px-1 pt-2">
      <div class="flex items-center gap-1.5">
        <span class="text-xs text-dimmed">Nexow</span>
        <UBadge :label="$t('header.network.testnet')" color="warning" variant="subtle" size="xs" class="uppercase" />
        <span class="font-mono text-[11px] text-dimmed pt-0.5">v{{ appVersion }}</span>
      </div>
    </div>
  </section>
</template>
