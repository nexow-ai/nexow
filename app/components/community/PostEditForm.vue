<script setup lang="ts">
const props = defineProps<{
  modelValue: string
  saving?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  save: []
  cancel: []
}>()
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <UTextarea
      :model-value="props.modelValue"
      :rows="3"
      autoresize
      variant="none"
      class="w-full rounded-lg border border-default bg-default px-2 py-1.5"
      :maxrows="8"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <div class="flex items-center justify-end gap-1">
      <AccountMessagesEmojiTrigger
        side="top"
        align="end"
        size="3xs"
        :disabled="saving"
        @select="(value) => emit('update:modelValue', props.modelValue + value)"
      />
      <UButton
        :label="$t('community.post.editCancel')"
        color="neutral"
        variant="ghost"
        size="3xs"
        :disabled="saving"
        @click="emit('cancel')"
      />
      <UButton
        icon="i-lucide-check"
        :label="$t('community.post.editSave')"
        color="primary"
        variant="soft"
        size="3xs"
        :loading="saving"
        @click="emit('save')"
      />
    </div>
  </div>
</template>
