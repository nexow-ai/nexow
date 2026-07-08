<script setup lang="ts">
defineProps<{
  icon: string
  titleKey: string
  bodyKey: string
}>()
</script>

<template>
  <div class="flex flex-col items-center gap-2 px-4 py-10 text-center">
    <UIcon :name="icon" class="size-8 text-dimmed" />
    <p class="text-sm font-medium text-muted">{{ $t(titleKey) }}</p>
    <p class="text-xs text-dimmed">{{ $t(bodyKey) }}</p>
  </div>
</template>
