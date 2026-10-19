<script setup lang="ts">
// What the next turn carries besides the prose: pinned connections and staged files.
import type { StagedAttachment } from '~/composables/widgets/useWidgetChatAttachments'

defineProps<{
  venues: { id: string; name: string; logoUrl: string | null; logoFit: 'contain' | 'cover' }[]
  staged: StagedAttachment[]
  busy?: boolean
}>()
const emit = defineEmits<{ unpin: [id: string]; remove: [id: string] }>()
const { t } = useI18n({ useScope: 'global' })

function attachmentIcon(kind: 'image' | 'pdf' | 'text'): string {
  if (kind === 'image') return 'i-lucide-image'
  return kind === 'pdf' ? 'i-lucide-file-text' : 'i-lucide-file-code-2'
}
</script>

<template>
  <div v-if="venues.length || staged.length" class="wc-chips flex flex-wrap items-center gap-1">
    <UTooltip v-for="v in venues" :key="v.id" :text="t('widget.chat.connections.pinnedHint', { name: v.name })">
      <span class="context-chip">
        <span
          class="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-[3px]"
          :class="v.logoUrl ? (v.logoFit === 'contain' ? 'bg-white' : 'bg-default') : 'bg-elevated'"
        >
          <img v-if="v.logoUrl" :src="v.logoUrl" :alt="v.name" class="size-full" :class="v.logoFit === 'cover' ? 'object-cover' : 'object-contain'">
          <span v-else class="text-[8px] font-semibold text-muted">{{ v.name.charAt(0) }}</span>
        </span>
        <span class="max-w-24 truncate">{{ v.name }}</span>
        <button v-if="!busy" type="button" class="context-chip-x" :aria-label="t('widget.chat.connections.remove', { name: v.name })" @click="emit('unpin', v.id)">
          <UIcon name="i-lucide-x" class="size-2.5" />
        </button>
      </span>
    </UTooltip>
    <UTooltip v-for="a in staged" :key="a.id" :text="a.name">
      <span class="context-chip">
        <img v-if="a.kind === 'image' && a.url" :src="a.url" :alt="a.name" class="size-3.5 shrink-0 rounded-[3px] object-cover">
        <UIcon v-else :name="attachmentIcon(a.kind)" class="size-3 shrink-0 text-primary/70" />
        <span class="max-w-24 truncate">{{ a.name }}</span>
        <button v-if="!busy" type="button" class="context-chip-x" :aria-label="t('widget.chat.attach.remove', { name: a.name })" @click="emit('remove', a.id)">
          <UIcon name="i-lucide-x" class="size-2.5" />
        </button>
      </span>
    </UTooltip>
  </div>
</template>
