<script setup lang="ts">
// Disclosure badge for a widget (or group) that contains a PUBLISHED/installed
// widget whose code actually calls ctx.usage.record — the one channel that makes
// a viewer's own data visible to OTHER players of the same widget (see
// app/widgets/sandbox.ts). Shown only when BOTH hold: the widget is an
// installed/community copy (has an origin stamp — see app/widgets/lineage.ts) AND
// its active code uses that capability (detectsUsageRecording) — most public
// widgets never touch it, so this stays quiet for them rather than warning on
// every community widget. Same hover-popover primitive as ConnectionsIcons.vue
// (same header, same interaction the user already knows).
import { ref, watch } from 'vue'
import { getActiveVersion, getWidgetRecord } from '~/widgets/db'
import { detectsUsageRecording } from '~/connections/scanWidgetCode'

const props = defineProps<{ widgets: { id: string; title: string }[] }>()

const { t } = useI18n({ useScope: 'global' })

const flagged = ref(false)

async function check() {
  const results = await Promise.all(
    props.widgets.map(async (w) => {
      const [record, version] = await Promise.all([getWidgetRecord(w.id), getActiveVersion(w.id)])
      return !!record?.origin && detectsUsageRecording(version?.code ?? '')
    })
  )
  flagged.value = results.some(Boolean)
}

watch(() => props.widgets.map((w) => w.id).join('|'), check, { immediate: true })

const popoverContent = { side: 'bottom' as const, align: 'start' as const, sideOffset: 6 }
</script>

<template>
  <UPopover
    v-if="flagged"
    mode="hover"
    enable-touch
    :open-delay="200"
    :close-delay="100"
    :content="popoverContent"
    :ui="{ content: 'w-64 p-2' }"
  >
    <span
      class="flex size-4 shrink-0 items-center justify-center rounded-sm bg-elevated text-muted"
      :aria-label="t('widget.usageBadge.title')"
    >
      <UIcon name="i-lucide-users-round" class="size-2.5" />
    </span>

    <template #content>
      <div class="flex items-start gap-2 p-1">
        <UIcon name="i-lucide-users-round" class="mt-0.5 size-3.5 shrink-0 text-muted" />
        <div class="min-w-0 flex-1">
          <p class="text-[12px] font-medium text-highlighted">{{ t('widget.usageBadge.title') }}</p>
          <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ t('widget.usageBadge.body') }}</p>
        </div>
      </div>
    </template>
  </UPopover>
</template>
