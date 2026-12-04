<script setup lang="ts">
// Which avatar Kwami wears — kwami.io's AvatarPanel picker: one card per renderer
// (icon, name, one line). A renderer this kwami build doesn't ship (Jarvis before 2.2)
// is shown but disabled, so the choice is visible and the reason is said.
import { RENDERER_ICONS, type KwamiRendererId } from '~/kwami/avatarConfig'

const props = defineProps<{
  modelValue: KwamiRendererId
  /** Renderers the loaded library can draw (null while it loads). */
  supported: ReadonlySet<KwamiRendererId> | null
}>()
const emit = defineEmits<{ 'update:modelValue': [KwamiRendererId] }>()
const { t } = useI18n({ useScope: 'global' })

// Eye and Particle face are retired from the picker (their ids stay valid so a saved
// choice still loads). Black hole is still being tuned, so it carries a chip.
const PICKER_RENDERERS: readonly KwamiRendererId[] = ['blob-xyz', 'eleven', 'jarvis', 'black-hole']
const EXPERIMENTAL: ReadonlySet<KwamiRendererId> = new Set(['black-hole'])

const available = (id: KwamiRendererId) => !props.supported || props.supported.has(id)
</script>

<template>
  <div class="grid grid-cols-2 gap-1.5 @[22rem]:grid-cols-3" role="radiogroup" :aria-label="t('kwami.avatar')">
    <button
      v-for="id in PICKER_RENDERERS"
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
        <span class="flex min-w-0 items-center gap-1">
          <span class="truncate text-xs font-medium" :class="modelValue === id ? 'text-highlighted' : 'text-default'">{{ t(`kwami.renderers.${id}.label`) }}</span>
          <UBadge v-if="EXPERIMENTAL.has(id)" :label="t('kwami.experimental')" color="warning" variant="subtle" size="sm" class="shrink-0 text-[9px] uppercase" />
        </span>
        <span class="line-clamp-2 text-[10px] text-dimmed">{{ available(id) ? t(`kwami.renderers.${id}.desc`) : t('kwami.rendererNeedsUpdate') }}</span>
      </span>
    </button>
  </div>
</template>
