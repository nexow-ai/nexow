<script setup lang="ts">
// The handset's inbox: a sheet that slides up over the screen from the chin's
// message button. The same list as the phone editor, dark.
defineProps<{ phoneId: string; phoneNumber: string | null }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="phone-sheet absolute inset-x-0 bottom-0 flex max-h-[78%] flex-col rounded-t-2xl bg-[#11161d]/97 text-white shadow-2xl backdrop-blur" data-phone-inbox-sheet>
    <div class="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
      <div class="min-w-0">
        <p class="text-xs font-semibold">{{ t('phones.controls.inbox') }}</p>
        <p v-if="phoneNumber" class="truncate font-mono text-[10px] text-white/50">{{ phoneNumber }}</p>
      </div>
      <button type="button" class="rounded-full p-1 text-white/70 hover:bg-white/10 hover:text-white" :aria-label="t('phones.screen.close')" @click="emit('close')">
        <UIcon name="i-lucide-x" class="size-4" />
      </button>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto p-2">
      <PhonesPhoneInbox :phone-id="phoneId" dark />
    </div>
  </div>
</template>
