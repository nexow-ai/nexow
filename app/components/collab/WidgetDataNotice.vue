<script setup lang="ts">
const props = defineProps<{ widgetId: string }>()
const notices = useWidgetDataNotices()
const notice = computed(() => notices.value[props.widgetId])
const { t } = useI18n({ useScope: 'global' })
const refresh = useWidgetRerender()
function apply() {
  const next = { ...notices.value }; delete next[props.widgetId]; notices.value = next
  refresh.rerender(props.widgetId)
}
</script>
<template>
  <div v-if="notice" role="status" class="absolute inset-x-2 top-2 z-30 rounded-lg border border-warning/40 bg-default p-2 text-xs shadow-sm">
    <p>{{ t('widget.dataCollab.notices.' + notice) }}</p>
    <button v-if="notice !== 'revoked' && notice !== 'code_changed'" type="button" class="mt-1 rounded border border-default px-2 py-1 text-primary" @click="apply">{{ t('widget.dataCollab.apply') }}</button>
  </div>
</template>
