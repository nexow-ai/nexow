<script setup lang="ts">
/** Confirm turning product tips off (opened from a tip toast action). */
const { t } = useI18n({ useScope: 'global' })
const { deactivateConfirmOpen, disableTips } = useTips()
</script>

<template>
  <UiConfirmModal
    v-model:open="deactivateConfirmOpen"
    :title="t('tips.deactivate.title')"
    :description="t('tips.deactivate.description')"
    :confirm-label="t('tips.deactivate.confirm')"
    confirm-color="warning"
    confirm-icon="i-lucide-bell-off"
    :cancel-label="t('tips.deactivate.cancel')"
    @confirm="disableTips"
  />
</template>
