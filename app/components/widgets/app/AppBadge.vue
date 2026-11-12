<script setup lang="ts">
// The APP badge: the chip for a widget whose tree carries a backend (it leads the
// widget's builder footer). A state dot
// says whether the backend this copy talks to is live; the popover says which backend
// (the author's, or your own), and opens the Backend tab. Same click-popover primitive
// as PublicBadge — a hover card is unreachable by touch and keyboard.
import { getWidgetRecord } from '~/widgets/db'
import type { WidgetAppStatusState } from '~/widgets/apps/record'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'

const props = withDefaults(defineProps<{
  widgetId: string
  /** Which way the popover opens — 'top' from a bar along the widget's bottom edge. */
  side?: 'top' | 'bottom'
}>(), { side: 'bottom' })

const emit = defineEmits<{ 'update:open': [open: boolean] }>()

const { t } = useI18n({ useScope: 'global' })
const appState = useWidgetAppState()
const editorTabs = useWidgetEditorTab()

const isApp = computed(() => !!appState.value[props.widgetId]?.isApp)

const lineageId = ref<string | undefined>()
/** What the head last saw — shown until the status route answers. */
const headState = ref<WidgetAppStatusState>('none')
const app = useWidgetApp(() => props.widgetId, () => lineageId.value, { live: false })

let seq = 0
async function readHead() {
  const gen = ++seq
  const record = await getWidgetRecord(props.widgetId).catch(() => undefined)
  if (gen !== seq) return
  lineageId.value = record?.lineage?.id
  headState.value = record?.app?.status?.state ?? 'none'
  if (record?.app?.target) app.target.value = record.app.target
}

watch(isApp, (v) => { if (v) void readHead() }, { immediate: true })

const state = computed<WidgetAppStatusState>(() => (app.loaded.value ? app.status.value : headState.value))

const dotClass = computed(() => {
  switch (state.value) {
    case 'live': return 'bg-success'
    case 'deploying': return 'bg-warning'
    case 'error': return 'bg-error'
    case 'paused': return 'bg-neutral-400'
    default: return 'bg-neutral-500/50'
  }
})

async function onOpen(open: boolean) {
  emit('update:open', open)
  if (!open) return
  await readHead()
  void app.load()
}

function openBackend() {
  editorTabs.open(props.widgetId, 'backend')
}

const popoverContent = computed(() => ({ side: props.side, align: 'start' as const, sideOffset: 6 }))
</script>

<template>
  <UPopover
    v-if="isApp"
    :content="popoverContent"
    :ui="{ content: 'w-64 p-2' }"
    @update:open="onOpen"
  >
    <button
      type="button"
      class="app-badge relative flex h-4 shrink-0 items-center gap-1 rounded-sm bg-elevated px-1 text-[9px] font-semibold uppercase tracking-wide text-primary"
      :aria-label="t('widget.app.badge')"
      :data-state="state"
      @pointerdown.stop
    >
      <UIcon name="i-lucide-server" class="size-2.5" />
      <span>{{ t('widget.app.badge') }}</span>
      <span class="size-1.5 rounded-full" :class="dotClass" aria-hidden="true" />
    </button>

    <template #content>
      <div class="flex flex-col gap-2 p-1">
        <div class="flex items-start gap-2">
          <UIcon name="i-lucide-server" class="mt-0.5 size-3.5 shrink-0 text-primary" />
          <div class="min-w-0 flex-1">
            <p class="text-[12px] font-medium text-highlighted">{{ t('widget.app.badge') }}</p>
            <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ t('widget.app.badgeHint') }}</p>
          </div>
        </div>
        <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t border-default pt-2 text-[11px]">
          <dt class="text-dimmed">{{ t('widget.app.target.label') }}</dt>
          <dd class="text-highlighted">{{ app.target.value === 'own' ? t('widget.app.target.own') : t('widget.app.target.canonical') }}</dd>
          <dt class="text-dimmed">{{ t('widget.app.statusLabel') }}</dt>
          <dd class="flex items-center gap-1.5 text-highlighted">
            <span class="size-1.5 rounded-full" :class="dotClass" aria-hidden="true" />
            {{ t(`widget.app.status.${state}`) }}
          </dd>
        </dl>
        <UButton
          size="xs"
          color="primary"
          variant="soft"
          icon="i-lucide-server"
          :label="t('widget.app.openBackend')"
          @click="openBackend"
        />
      </div>
    </template>
  </UPopover>
</template>
