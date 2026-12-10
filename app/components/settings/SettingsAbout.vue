<script setup lang="ts">
// About / footer for the General tab: the live app version (read from
// runtimeConfig.public.appVersion, which Nuxt sources from package.json), a
// "Beta" badge, and a shortcut to the shared "Report a bug" modal.
const { public: { appVersion } } = useRuntimeConfig()
const { show: showReportBug } = useReportBugModal()
</script>

<template>
  <section class="flex flex-col gap-2">
    <h3 class="settings-heading">
      <UIcon name="i-lucide-bug" class="size-4 text-muted" />
      {{ $t('settings.general.report.title') }}
    </h3>
    <div class="settings-card">
      <SettingsOptionRow :title="$t('settings.general.report.title')" :description="$t('settings.general.report.hint')">
        <UButton
          :label="$t('settings.general.report.button')"
          icon="i-lucide-bug"
          size="sm"
          color="neutral"
          variant="outline"
          @click="showReportBug()"
        />
      </SettingsOptionRow>
    </div>

    <!-- Version + Beta footer -->
    <div class="mt-2 flex items-center justify-center px-1">
      <div class="flex items-center gap-1.5">
        <span class="text-xs text-dimmed">Nexow</span>
        <UBadge :label="$t('settings.general.about.beta')" color="primary" variant="subtle" size="xs" />
        <span class="font-mono text-[11px] text-dimmed pt-0.5">v{{ appVersion }}</span>
      </div>
    </div>
  </section>
</template>
