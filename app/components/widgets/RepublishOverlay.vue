<script setup lang="ts">
const props = defineProps<{
  hasMarketplace: boolean
  hasCommunity: boolean
}>()

const emit = defineEmits<{
  marketplace: []
  community: []
  dismiss: []
}>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div
    class="absolute inset-x-2 bottom-2 z-20"
    data-republish-overlay
    @pointerdown.stop
  >
    <div class="rounded-lg border border-default bg-default/95 p-2.5 shadow-lg backdrop-blur-sm">
      <p class="text-[12px] font-medium text-highlighted">{{ t('widget.republish.title') }}</p>
      <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ t('widget.republish.body') }}</p>
      <div class="mt-2 flex flex-wrap items-center gap-1.5">
        <UButton
          v-if="props.hasMarketplace"
          size="xs"
          color="primary"
          variant="solid"
          icon="i-lucide-store"
          :label="t('widget.republish.marketplace')"
          @click="emit('marketplace')"
        />
        <UButton
          v-if="props.hasCommunity"
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-users"
          :label="t('widget.republish.community')"
          @click="emit('community')"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :label="t('widget.republish.dismiss')"
          @click="emit('dismiss')"
        />
      </div>
    </div>
  </div>
</template>
