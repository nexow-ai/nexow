<script setup lang="ts">
defineProps<{
  icon: string
  titleKey: string
  bodyKey: string
  actionLabelKey?: string
  actionIcon?: string
  hintKey?: string
}>()

const emit = defineEmits<{ action: [] }>()
</script>

<template>
  <div class="welcome-panel flex flex-col items-center gap-3 rounded-xl border border-default bg-elevated/50 px-4 py-6 text-center">
    <div class="flex size-11 items-center justify-center rounded-2xl bg-primary/10">
      <UIcon :name="icon" class="size-5 text-primary" />
    </div>
    <div class="space-y-1.5">
      <p class="text-sm font-semibold text-highlighted">{{ $t(titleKey) }}</p>
      <p class="text-xs leading-relaxed text-muted">{{ $t(bodyKey) }}</p>
    </div>
    <UButton
      v-if="actionLabelKey"
      :label="$t(actionLabelKey)"
      :icon="actionIcon ?? 'i-lucide-plus'"
      color="primary"
      variant="soft"
      size="sm"
      block
      class="max-w-[14rem]"
      @click="emit('action')"
    />
    <p v-if="hintKey" class="max-w-[16rem] text-[11px] leading-snug text-dimmed">
      {{ $t(hintKey) }}
    </p>
  </div>
</template>
