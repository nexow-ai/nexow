<script setup lang="ts">
// Nexow DAO placeholder tab — governance lands here later.
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
    <div class="flex size-14 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-inset ring-primary/20">
      <UIcon name="i-lucide-landmark" class="size-7 text-primary" />
    </div>
    <p class="text-base font-semibold text-highlighted">{{ t('community.dao.title') }}</p>
    <p class="max-w-xs text-xs text-muted">{{ t('community.dao.body') }}</p>
    <UBadge color="primary" variant="subtle" size="sm">{{ t('community.dao.comingSoon') }}</UBadge>
  </div>
</template>
