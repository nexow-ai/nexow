<script setup lang="ts">
// The community @handle input, shared by the sign-up step, the "pick a handle"
// gate and the profile editor so all three validate + look identical. Smart on
// purpose: it owns the live availability check and surfaces the result two ways —
// `v-model` for the (lowercased) value and `v-model:status` so the parent can gate
// its submit button on availability.
import { ref, watch } from 'vue'
import { useUsernameAvailability, useUsernameFeedback, type UsernameStatus } from '~/composables/account/useUsername'

const props = defineProps<{
  modelValue: string
  size?: 'sm' | 'md'
  autofocus?: boolean
  // Hide the neutral hint line while the field is untouched (used by the profile
  // editor, where the field is pre-filled and a permanent hint reads as noise).
  hideIdleMessage?: boolean
  // Treat this handle as "not taken" even if it exists — the caller's own current
  // handle, so editing it back to itself doesn't flag as taken.
  ignore?: () => string | null | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:status': [status: UsernameStatus]
}>()

// Local mirror of the value so the availability watcher has a ref to track.
const value = ref(props.modelValue)
watch(() => props.modelValue, (v) => { if (v !== value.value) value.value = v })

const { status } = useUsernameAvailability(value, { ignore: props.ignore })
watch(status, (s) => emit('update:status', s), { immediate: true })

const { message, toneClass, color, icon } = useUsernameFeedback(status)

// Force lowercase as they type (position-preserving, so no cursor jump).
function onInput(v: unknown) {
  const next = String(v).toLowerCase()
  value.value = next
  emit('update:modelValue', next)
}
</script>

<template>
  <div>
    <UInput
      :model-value="value"
      autocomplete="username"
      autocapitalize="none"
      spellcheck="false"
      :autofocus="autofocus"
      :placeholder="$t('account.auth.username.placeholder')"
      :color="color"
      :highlight="status.state === 'taken' || status.state === 'invalid'"
      :size="size ?? 'md'"
      class="w-full"
      @update:model-value="onInput"
    >
      <template #leading>
        <span class="text-sm text-dimmed">@</span>
      </template>
      <template #trailing>
        <UIcon v-if="icon" :name="icon.name" :class="icon.class" />
      </template>
    </UInput>
    <p v-if="!(hideIdleMessage && status.state === 'idle')" class="mt-1 text-xs" :class="toneClass">
      {{ message.text }}
    </p>
  </div>
</template>
