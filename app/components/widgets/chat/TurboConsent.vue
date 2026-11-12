<script setup lang="ts">
// Turbo's cost, agreed to before it is on. A Turbo turn may run a team of up to
// TURBO_MAX_AGENTS agents at once, and each one spends its own tokens — so turning it on
// (the button, /turbo) or sending the queue in parallel (which runs as a team) asks first,
// unless this device said "don't ask again" (useTurboConsent).
import { ref, watch } from 'vue'
import { TURBO_MAX_AGENTS } from '~/codegen/teamMode'

const props = defineProps<{
  open: boolean
  /** What is being switched on: the Turbo button, or the queue's Parallel mode. */
  purpose: 'turbo' | 'queue'
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: [remember: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })
const remember = ref(false)
watch(() => props.open, (open) => { if (open) remember.value = false })

function onConfirm() {
  emit('confirm', remember.value)
  emit('update:open', false)
}
</script>

<template>
  <UiModal
    :open="open"
    :title="purpose === 'queue' ? t('widget.chat.turbo.queueTitle') : t('widget.chat.turbo.title')"
    :description="t('widget.chat.turbo.description', { max: TURBO_MAX_AGENTS })"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3 text-sm">
        <p v-if="purpose === 'queue'" class="text-muted">{{ t('widget.chat.turbo.queueBody') }}</p>
        <ul class="flex flex-col gap-2">
          <li class="flex gap-2">
            <UIcon name="i-lucide-zap" class="mt-0.5 size-4 shrink-0 text-primary" />
            <span>{{ t('widget.chat.turbo.pointSpeed', { max: TURBO_MAX_AGENTS }) }}</span>
          </li>
          <li class="flex gap-2">
            <UIcon name="i-lucide-coins" class="mt-0.5 size-4 shrink-0 text-warning" />
            <span>{{ t('widget.chat.turbo.pointCost', { max: TURBO_MAX_AGENTS }) }}</span>
          </li>
          <li class="flex gap-2">
            <UIcon name="i-lucide-scale" class="mt-0.5 size-4 shrink-0 text-muted" />
            <span>{{ t('widget.chat.turbo.pointSmart') }}</span>
          </li>
          <li class="flex gap-2">
            <UIcon name="i-lucide-user" class="mt-0.5 size-4 shrink-0 text-muted" />
            <span>{{ t('widget.chat.turbo.pointSolo') }}</span>
          </li>
        </ul>
        <UCheckbox v-model="remember" :label="t('widget.chat.turbo.remember')" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton :label="t('widget.chat.turbo.cancel')" color="neutral" variant="soft" @click="emit('update:open', false)" />
        <UButton
          :label="purpose === 'queue' ? t('widget.chat.turbo.confirmQueue') : t('widget.chat.turbo.confirm')"
          color="warning"
          icon="i-lucide-zap"
          @click="onConfirm"
        />
      </div>
    </template>
  </UiModal>
</template>
