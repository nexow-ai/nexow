<script setup lang="ts">
// Header button that reveals the data connections in use. Given one widget (a
// standalone widget's header) it lists that widget's connections flat; given a
// group's members it shows one titled block per member so you can see what each
// widget in the group connects to. Each widget's rows merge runtime-resolved
// venues with a static scan of its code (custom fetches included) — see
// useWidgetConnectionRows.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { getActiveVersion } from '~/widgets/db'
import { useWidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'

const props = defineProps<{ widgets: { id: string; title: string }[] }>()

const { buildRows } = useWidgetConnectionRows()

// Active code per widget, read lazily when the popover opens (cheap IDB reads) and
// refreshed on each open so a regeneration is reflected. The static scan needs it
// even for members whose iframe isn't mounted (e.g. an inactive group tab).
const open = ref(false)
const codes = ref<Record<string, string>>({})

// The widget body is a sandboxed iframe: clicks inside it stay in that document,
// so the popover's outside-click dismissal never sees them and it stays open.
// Focusing the iframe blurs the host window, though — close on that so a click on
// a running widget dismisses the popover like any other outside click.
function closeOnBlur() {
  open.value = false
}

watch(open, async (isOpen) => {
  if (import.meta.client) {
    if (isOpen) window.addEventListener('blur', closeOnBlur)
    else window.removeEventListener('blur', closeOnBlur)
  }
  if (isOpen) {
    const entries = await Promise.all(
      props.widgets.map(async (w) => [w.id, (await getActiveVersion(w.id))?.code ?? ''] as const)
    )
    codes.value = Object.fromEntries(entries)
  }
})

onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('blur', closeOnBlur)
})

const isGroup = computed(() => props.widgets.length > 1)

// One entry per widget with its built rows; empty widgets are dropped so a group
// popover only lists members that actually connect to something.
const perWidget = computed(() =>
  props.widgets
    .map((w) => ({ id: w.id, title: w.title, ...buildRows(w.id, codes.value[w.id] ?? '') }))
    .filter((w) => w.venues.length > 0 || !!w.custom)
)

const hasAny = computed(() => perWidget.value.length > 0)
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'bottom', align: 'end' }">
    <UButton
      icon="i-lucide-cable"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :aria-label="$t('widget.connections.title')"
      :title="$t('widget.connections.title')"
      @pointerdown.stop
    />

    <template #content>
      <div class="w-64 p-2">
        <div class="mb-1.5 px-1 text-xs font-semibold text-highlighted">
          {{ $t('widget.connections.title') }}
        </div>

        <div v-if="!hasAny" class="px-1 py-2 text-xs text-dimmed">
          {{ $t('widget.connections.empty') }}
        </div>

        <!-- Standalone widget: a flat list. -->
        <DashboardWidgetConnectionsList
          v-else-if="!isGroup"
          :venues="perWidget[0]!.venues"
          :custom="perWidget[0]!.custom"
        />

        <!-- Group: one titled block per member that connects to something. -->
        <div v-else class="flex flex-col gap-2">
          <div v-for="w in perWidget" :key="w.id">
            <div class="mb-0.5 flex items-center gap-1.5 px-1 text-[11px] font-medium text-muted">
              <UIcon name="i-lucide-layout-dashboard" class="size-3 shrink-0" />
              <span class="truncate">{{ w.title }}</span>
            </div>
            <DashboardWidgetConnectionsList :venues="w.venues" :custom="w.custom" />
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>
