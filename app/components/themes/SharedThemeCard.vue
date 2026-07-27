<script setup lang="ts">
// One community theme, as both marketplaces render it: light/dark swatch, name,
// author credit, install / installed toggle, description and install count.
// Shared by the Themes panel's Discover tab and the Marketplace panel's Themes
// tab — the interaction around it lives in useSharedThemeInstall.
import type { SharedTheme } from '~/themes/contract'

defineProps<{
  shared: SharedTheme
  installing?: boolean
}>()

const emit = defineEmits<{
  install: []
  uninstall: []
}>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
    <div class="flex items-center gap-2">
      <ThemesThemeSwatch :light="shared.prefs.themes.light" :dark="shared.prefs.themes.dark" />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-default">{{ shared.name }}</p>
        <p class="truncate text-[11px] text-dimmed">
          {{ t('themes.byAuthor', { name: shared.authorDisplayName || shared.authorUsername }) }}
        </p>
      </div>
      <UButton
        v-if="!shared.isInstalled"
        :label="t('themes.install')"
        icon="i-lucide-download"
        color="primary"
        variant="subtle"
        size="xs"
        :loading="installing"
        @click="emit('install')"
      />
      <UButton
        v-else
        :label="t('themes.uninstall')"
        icon="i-lucide-check"
        color="neutral"
        variant="ghost"
        size="xs"
        @click="emit('uninstall')"
      />
    </div>
    <p v-if="shared.description" class="text-xs leading-snug text-muted">{{ shared.description }}</p>
    <p class="text-[11px] text-dimmed">{{ t('themes.installCount', { count: shared.installCount }, shared.installCount) }}</p>
  </div>
</template>
