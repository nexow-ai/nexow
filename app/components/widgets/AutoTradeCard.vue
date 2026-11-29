<script setup lang="ts">
// "This widget trades without asking" — shown in the Backend tab while the widget holds
// its auto-trade consent (WidgetRecord.autoTrade), with the one button that takes it back.
// Renders nothing otherwise: the consent is only ever GIVEN behind the trade & risk warning.
import { hasAutoTrade, stopAutoTrade } from '~/widgets/autoTrade'

const props = defineProps<{ widgetId: string }>()
const { t } = useI18n({ useScope: 'global' })
const on = ref(false)

onMounted(async () => {
  on.value = await hasAutoTrade(props.widgetId)
})

async function stop() {
  await stopAutoTrade(props.widgetId)
  on.value = false
}
</script>

<template>
  <WidgetsAppSection v-if="on" icon="i-lucide-shield-alert" :title="t('widget.autoTrade.section')">
    <template #actions>
      <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-octagon-x" :label="t('widget.autoTrade.stop')" @click="stop" />
    </template>
    <p class="text-[11px] leading-snug text-warning">{{ t('widget.autoTrade.on') }}</p>
  </WidgetsAppSection>
</template>
