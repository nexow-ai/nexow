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

// Callers that send the viewer here from elsewhere on the page (the feed's empty
// state) need to put the caret in the field. Reaching through the root element
// rather than reaching into UInput's internals. A hidden
// instance (the responsive twin that's display:none) simply ignores the focus,
// so callers holding both may ask each without checking which one is on screen.
const root = ref<HTMLElement | null>(null)

function focus() {
  root.value?.querySelector('input')?.focus()
}

defineExpose({ focus })

// The placeholder is set once mounted, not during server render / hydration: the
// server renders in the source language and the reader's own arrives with the
// client. Text nodes follow that switch; an attribute that hydration found already
// present is never patched, so the field stayed in English.
const mounted = ref(false)
onMounted(() => { mounted.value = true })
</script>

<template>
  <div ref="root" class="flex w-full max-w-2xl items-center gap-1.5">
    <UInput
      :model-value="modelValue"
      icon="i-lucide-search"
      size="xs"
      :class="inputClass"
      :ui="{ base: 'rounded-full' }"
      :placeholder="mounted ? placeholder : undefined"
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
