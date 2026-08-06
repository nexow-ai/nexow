<script setup lang="ts">
// The list view of the Links tab: the "new link" form (pick a sibling, one/two-way)
// plus every Link touching this widget, each openable for editing. Reads the Links
// store directly; opening or creating a link asks the parent to switch to the editor.
import type { Widget } from '~/composables/widgets/useDashboards'
import { useLinks } from '~/composables/links/useLinks'
import type { Link } from '~/widgets/db/linkDb'

const props = withDefaults(
  defineProps<{ widgetId: string, siblings?: Widget[] }>(),
  { siblings: () => [] }
)
const emit = defineEmits<{ edit: [id: string] }>()

const { t } = useI18n({ useScope: 'global' })
const links = useLinks()

// Siblings on the same dashboard, excluding self — the linkable targets.
const linkable = computed(() => props.siblings.filter((w) => w.id !== props.widgetId))
const titleById = computed(() => {
  const m = new Map<string, string>()
  for (const w of props.siblings) m.set(w.id, w.title)
  return m
})
const selectItems = computed(() => linkable.value.map((w) => ({ label: w.title, value: w.id })))

const myLinks = computed(() =>
  links.links.value.filter((l) => l.sourceWidgetId === props.widgetId || l.targetWidgetId === props.widgetId)
)

// The other endpoint + a direction glyph, from THIS widget's point of view.
function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleById.value.get(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

const newTargetId = ref<string>('')
const newBidirectional = ref(false)
async function createLink() {
  if (!newTargetId.value) return
  const link = await links.create({
    sourceWidgetId: props.widgetId,
    targetWidgetId: newTargetId.value,
    bidirectional: newBidirectional.value
  })
  newTargetId.value = ''
  newBidirectional.value = false
  emit('edit', link.id)
}
async function removeLink(id: string) {
  await links.remove(id)
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <!-- New link -->
    <div class="shrink-0 rounded-lg border border-default bg-default/40 p-2">
      <div class="mb-1.5 text-xs font-medium text-muted">{{ $t('links.newLink') }}</div>
      <p v-if="!linkable.length" class="text-xs text-dimmed">
        {{ $t('links.addWidgetToLink') }}
      </p>
      <div v-else class="flex flex-col gap-2">
        <USelect
          v-model="newTargetId"
          :items="selectItems"
          size="xs"
          :placeholder="$t('links.linkToWidget')"
        />
        <div class="flex items-center justify-between gap-2">
          <USwitch v-model="newBidirectional" size="xs" :label="$t('links.twoWay')" />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-link"
            :label="$t('links.create')"
            :disabled="!newTargetId"
            @click="createLink"
          />
        </div>
      </div>
    </div>

    <!-- Existing links -->
    <div class="min-h-40 flex-1 overflow-auto">
      <div
        v-if="!myLinks.length"
        class="links-empty flex flex-col items-center gap-2.5 px-1 py-4 text-center"
        role="status"
      >
        <LinksEmptyArt />
        <div class="flex max-w-[15rem] flex-col items-center gap-1">
          <p class="text-[13px] font-semibold tracking-tight text-highlighted">
            {{ $t('links.emptyTitle') }}
          </p>
          <p class="text-[11px] leading-snug text-muted">
            {{ $t('links.emptyBody') }}
          </p>
        </div>
      </div>
      <div
        v-for="l in myLinks"
        :key="l.id"
        class="mb-1 flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
        :class="l.enabled ? '' : 'opacity-60'"
      >
        <button class="flex min-w-0 flex-1 items-center gap-1.5 text-left" @click="emit('edit', l.id)">
          <UIcon name="i-lucide-link" class="size-3.5 shrink-0 text-dimmed" />
          <span class="truncate text-xs text-highlighted">{{ l.title }}</span>
          <span class="shrink-0 text-[11px] text-dimmed">{{ arrow(l) }} {{ other(l).title }}</span>
        </button>
        <USwitch
          :model-value="l.enabled"
          size="xs"
          :aria-label="l.enabled ? $t('links.disableLink') : $t('links.enableLink')"
          @update:model-value="links.toggle(l.id, $event)"
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('links.deleteLink')"
          @click="removeLink(l.id)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.links-empty {
  animation: links-empty-in 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes links-empty-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .links-empty {
    animation: none;
  }
}
</style>
