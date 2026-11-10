<script setup lang="ts">
// Which avatar Kwami wears — kwami.io's AvatarPanel picker: one card per renderer
// (icon, name, one line). A renderer this kwami build doesn't ship (Jarvis before 2.2)
// is shown but disabled, so the choice is visible and the reason is said.
import { KWAMI_RENDERERS, RENDERER_ICONS, type KwamiRendererId } from '~/kwami/avatarConfig'

const props = defineProps<{
  modelValue: KwamiRendererId
  /** Renderers the loaded library can draw (null while it loads). */
  supported: ReadonlySet<KwamiRendererId> | null
}>()
const emit = defineEmits<{ 'update:modelValue': [KwamiRendererId] }>()
const { t } = useI18n({ useScope: 'global' })

const available = (id: KwamiRendererId) => !props.supported || props.supported.has(id)
</script>

<template>
  <div class="grid grid-cols-2 gap-1.5 @[22rem]:grid-cols-3" role="radiogroup" :aria-label="t('kwami.avatar')">
    <button
      v-for="id in KWAMI_RENDERERS"
      :key="id"
      type="button"
      role="radio"
      :aria-checked="modelValue === id"
      :disabled="!available(id)"
      :title="available(id) ? t(`kwami.renderers.${id}.desc`) : t('kwami.rendererNeedsUpdate')"
      class="group flex min-w-0 items-start gap-2 rounded-lg p-2 text-left ring-1 ring-inset transition-colors disabled:cursor-not-allowed disabled:opacity-45"
      :class="modelValue === id ? 'bg-primary/10 ring-primary/50' : 'bg-elevated/50 ring-default hover:bg-elevated hover:ring-accented'"
      @click="emit('update:modelValue', id)"
    >
      <UIcon :name="RENDERER_ICONS[id]" class="mt-0.5 size-4 shrink-0" :class="modelValue === id ? 'text-primary' : 'text-muted'" />
      <span class="flex min-w-0 flex-col leading-tight">
        <span class="truncate text-xs font-medium" :class="modelValue === id ? 'text-highlighted' : 'text-default'">{{ t(`kwami.renderers.${id}.label`) }}</span>
        <span class="line-clamp-2 text-[10px] text-dimmed">{{ available(id) ? t(`kwami.renderers.${id}.desc`) : t('kwami.rendererNeedsUpdate') }}</span>
      </span>
    </button>
  </div>
</template>
