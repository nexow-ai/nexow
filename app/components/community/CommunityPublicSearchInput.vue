<script setup lang="ts">
withDefaults(
  defineProps<{
    modelValue: string
    placeholder: string
    clearLabel: string
    loading?: boolean
    inputClass?: string
  }>(),
  {
    loading: false,
    inputClass: 'w-full'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  clear: []
  focus: []
  submit: []
}>()
</script>

<template>
  <div class="flex w-full max-w-2xl items-center gap-1.5">
    <UInput
      :model-value="modelValue"
      icon="i-lucide-search"
      size="xs"
      :class="inputClass"
      :ui="{ base: 'rounded-full' }"
      :placeholder="placeholder"
      :loading="loading"
      @update:model-value="emit('update:modelValue', String($event ?? ''))"
      @focus="emit('focus')"
      @keydown.enter.prevent="emit('submit')"
    />
    <UButton
      v-if="modelValue"
      icon="i-lucide-x"
      color="neutral"
      variant="ghost"
      size="3xs"
      square
      :aria-label="clearLabel"
      @click="emit('clear')"
    />
  </div>
</template>
