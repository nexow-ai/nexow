<script setup lang="ts">
// Password input shared by every password step in the auth modal so they all
// look and behave identically: a leading lock glyph and a trailing eye toggle
// that flips the field between masked and revealed. Thin wrapper over UInput —
// it just forwards v-model and the usual native attrs.
const props = withDefaults(defineProps<{
  modelValue: string
  autocomplete?: string
  autofocus?: boolean
  placeholder?: string
}>(), {
  autocomplete: 'current-password',
  autofocus: false,
  placeholder: ''
})

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const { t } = useI18n({ useScope: 'global' })

const reveal = ref(false)
</script>

<template>
  <UInput
    :model-value="props.modelValue"
    :type="reveal ? 'text' : 'password'"
    :autocomplete="props.autocomplete"
    :autofocus="props.autofocus"
    :placeholder="props.placeholder"
    leading-icon="i-lucide-lock-keyhole"
    size="md"
    class="w-full"
    @update:model-value="emit('update:modelValue', String($event))"
  >
    <template #trailing>
      <UButton
        :icon="reveal ? 'i-lucide-eye-off' : 'i-lucide-eye'"
        :aria-label="reveal ? t('account.auth.hidePassword') : t('account.auth.showPassword')"
        color="neutral"
        variant="link"
        size="sm"
        tabindex="-1"
        @click="reveal = !reveal"
      />
    </template>
  </UInput>
</template>
