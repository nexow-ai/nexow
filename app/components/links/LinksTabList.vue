<script setup lang="ts">
// The Links tab hub: an animated map of what this widget is wired to, a picker for
// adding more (other widgets, or data Connections/Bots/Agents), and the merged list
// of everything currently wired ("My wiring"). Two genuinely different mechanisms
// live behind one picker:
//   - Widgets: an AI-generated glue Link (unchanged mechanism — see LinksTabEditor).
//   - Sources (Connections/Bots/Agents): a lightweight WidgetAttachment (no glue
//     code) that only exists after an AI rebuild teaches this widget's OWN code to
//     use it (see LinksRebuildBar). Staged, not automatic — see the plan.
import { computed, ref } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { useWidgetAttachments } from '~/composables/links/useWidgetAttachments'
import { useLinkableWidgets } from '~/composables/links/useLinkableWidgets'
import type { Link } from '~/widgets/db/linkDb'
import type { AttachmentKind, StagedAttachment } from '~/widgets/db/attachmentDb'
import type { LinksRadialNode } from './radialTypes'

const props = defineProps<{ widgetId: string }>()
const emit = defineEmits<{ edit: [id: string] }>()

const { t } = useI18n({ useScope: 'global' })
const links = useLinks()
const attachmentsStore = useWidgetAttachments()
const { titleFor } = useLinkableWidgets(() => props.widgetId)

const mode = ref<'widgets' | 'sources'>('widgets')
const staged = ref<StagedAttachment[]>([])

const myLinks = computed(() =>
  links.links.value.filter((l) => l.sourceWidgetId === props.widgetId || l.targetWidgetId === props.widgetId)
)
const myAttachments = computed(() => attachmentsStore.attachments.value.filter((a) => a.widgetId === props.widgetId))

function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleFor(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

const KIND_ICON: Record<AttachmentKind, string> = {
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit'
}

async function removeLink(id: string) {
  await links.remove(id)
}
async function removeAttachment(id: string) {
  await attachmentsStore.remove(id)
}

// --- Widget picker -> hand off to the existing create-or-open flow in LinksTab.vue.
async function onPickWidget(targetId: string) {
  const link = await links.create({ sourceWidgetId: props.widgetId, targetWidgetId: targetId })
  emit('edit', link.id)
}

// --- Source picker -> stage/unstage (the actual rebuild lives in LinksRebuildBar).
function onToggleSource(payload: StagedAttachment) {
  const i = staged.value.findIndex((s) => s.kind === payload.kind && s.targetId === payload.targetId)
  if (i >= 0) staged.value = staged.value.filter((_, idx) => idx !== i)
  else staged.value = [...staged.value, payload]
}
function onRemoveStaged(index: number) {
  staged.value = staged.value.filter((_, i) => i !== index)
}
function onRebuilt() {
  staged.value = []
}

// --- The live map: enabled links + attachments, as radial nodes.
const radialNodes = computed<LinksRadialNode[]>(() => [
  ...myLinks.value.filter((l) => l.enabled).map((l) => ({ id: l.id, kind: 'widget' as const, label: other(l).title })),
  ...myAttachments.value.filter((a) => a.enabled).map((a) => ({ id: a.id, kind: a.kind, label: a.label }))
])

const hasWiring = computed(() => myLinks.value.length > 0 || myAttachments.value.length > 0)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <LinksRadialArt :nodes="radialNodes" />
    <p class="text-center text-[11px] leading-snug text-muted">
      {{ mode === 'widgets' ? t('links.explainWidgets') : t('links.explainSources') }}
    </p>

    <div class="flex shrink-0 gap-1 rounded-lg bg-elevated/60 p-0.5">
      <button
        type="button"
        class="mode-tab"
        :class="{ 'mode-tab-on': mode === 'widgets' }"
        @click="mode = 'widgets'"
      >
        {{ t('links.tabs.widgets') }}
      </button>
      <button
        type="button"
        class="mode-tab"
        :class="{ 'mode-tab-on': mode === 'sources' }"
        @click="mode = 'sources'"
      >
        {{ t('links.tabs.sources') }}
      </button>
    </div>

    <LinksWidgetPicker v-if="mode === 'widgets'" :widget-id="widgetId" @pick="onPickWidget" />
    <template v-else>
      <LinksSourcePicker :staged="staged" @toggle="onToggleSource" />
      <LinksRebuildBar
        v-if="staged.length"
        :widget-id="widgetId"
        :staged="staged"
        @remove="onRemoveStaged"
        @rebuilt="onRebuilt"
      />
    </template>

    <!-- My wiring -->
    <div class="min-h-32 shrink-0 border-t border-default pt-2">
      <p class="mb-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
        {{ t('links.myWiring') }}
      </p>
      <div
        v-if="!hasWiring"
        class="links-empty flex flex-col items-center gap-2.5 px-1 py-4 text-center"
        role="status"
      >
        <LinksEmptyArt />
        <div class="flex max-w-[15rem] flex-col items-center gap-1">
          <p class="text-[13px] font-semibold tracking-tight text-highlighted">
            {{ t('links.emptyTitle') }}
          </p>
          <p class="text-[11px] leading-snug text-muted">
            {{ t('links.emptyBody') }}
          </p>
        </div>
      </div>
      <div v-else class="flex flex-col gap-1">
        <div
          v-for="l in myLinks"
          :key="l.id"
          class="flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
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
            :aria-label="l.enabled ? t('links.disableLink') : t('links.enableLink')"
            @update:model-value="links.toggle(l.id, $event)"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('links.deleteLink')"
            @click="removeLink(l.id)"
          />
        </div>

        <div
          v-for="a in myAttachments"
          :key="a.id"
          class="flex items-center gap-2 rounded-md border border-default px-2 py-1.5"
          :class="a.enabled ? '' : 'opacity-60'"
        >
          <span class="flex min-w-0 flex-1 items-center gap-1.5">
            <UIcon :name="KIND_ICON[a.kind]" class="size-3.5 shrink-0 text-dimmed" />
            <span class="truncate text-xs text-highlighted">{{ a.label }}</span>
          </span>
          <USwitch
            :model-value="a.enabled"
            size="xs"
            :aria-label="a.enabled ? t('links.disableAttachment') : t('links.enableAttachment')"
            @update:model-value="attachmentsStore.setEnabled(a.id, $event)"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('links.removeAttachment')"
            @click="removeAttachment(a.id)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mode-tab {
  flex: 1;
  border-radius: 0.4rem;
  padding: 0.3rem 0.5rem;
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-text-muted);
  transition: background 0.12s, color 0.12s;
}
.mode-tab-on {
  background: var(--ui-bg);
  color: var(--ui-text-highlighted);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.06);
}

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
