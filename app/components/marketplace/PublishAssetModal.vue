<script setup lang="ts">
// The publish dialog for a saved widget, screen or workspace (and bots).
//
// Two things make it more than a form. First, the LINEAGE banner: when the entry was
// installed from the marketplace, publishing it is a REMAKE, and the dialog says
// whose work it descends from before anything ships — credit is not a surprise the
// author discovers afterwards. Second, publishing to the marketplace and posting to
// the community feed are separate acts: the asset is always listed in the
// marketplace, the announcement post is a deliberate opt-in (off by default).
//
// Identity, timestamp and version number are NOT collected here — the server stamps
// them from the session (see publish_marketplace_asset).
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import type { AssetKind, AssetOrigin } from '~/marketplace/assetTypes'

const props = defineProps<{
  open: boolean
  kind: AssetKind
  title: string
  /** Widgets / screens the payload contains, for the summary line. */
  widgetCount: number
  screenCount?: number
  /** Overrides the computed count summary (bots pass their spec sentence). */
  summary?: string
  description?: string
  category?: string
  tags?: string[]
  /** Provenance of the copy being published, when it descends from a published one. */
  origin?: AssetOrigin | null
  /** True when that parent version is the viewer's own (an update, not a remake). */
  originIsMine?: boolean
  publishing?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  publish: [value: {
    description: string
    category: string
    tags: string[]
    body: string
    shareToFeed: boolean
  }]
}>()

const { t } = useI18n({ useScope: 'global' })

const description = ref('')
const category = ref('other')
const tagsText = ref('')
const body = ref('')
const shareToFeed = ref(false)

// Refill from the entry each time the dialog opens, so reopening after a cancel
// doesn't show the previous entry's metadata.
watch(
  () => props.open,
  (open) => {
    if (!open) return
    description.value = props.description ?? ''
    category.value = props.category || 'other'
    tagsText.value = (props.tags ?? []).join(', ')
    body.value = ''
    shareToFeed.value = false
  },
  { immediate: true }
)

// Widened to plain strings: the select's model is a free string (a payload restored
// from an older publish may carry a category this build no longer lists), and the
// literal union from WIDGET_CATEGORIES would reject it.
const categoryItems = computed<{ value: string; label: string }[]>(() =>
  WIDGET_CATEGORIES.map((c) => ({ value: c as string, label: t(`widget.categories.${c}`, c) }))
)

function tagList(): string[] {
  return [
    ...new Set(
      tagsText.value
        .split(/[,;]/)
        .map((s) => s.trim().toLowerCase().replace(/^#/, ''))
        .filter(Boolean)
    )
  ].slice(0, 8)
}

const summary = computed(() => {
  if (props.summary) return props.summary
  return props.kind === 'workspace'
    ? t('marketplace.publish.summaryWorkspace', {
        screens: props.screenCount ?? 0,
        widgets: props.widgetCount
      })
    : t('marketplace.publish.summaryScreen', { widgets: props.widgetCount })
})

// Bots never announce to the feed (it has no bot card yet) — the switch is hidden
// and the flag forced off, mirroring what publish_marketplace_asset enforces.
const canShareToFeed = computed(() => props.kind !== 'bot')

function onPublish() {
  emit('publish', {
    description: description.value.trim(),
    category: category.value || 'other',
    tags: tagList(),
    body: body.value.trim(),
    shareToFeed: canShareToFeed.value && shareToFeed.value
  })
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('marketplace.publish.title', { name: props.title })"
    :description="summary"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <!-- Lineage: what this publication will descend from. -->
        <div
          v-if="props.origin"
          class="flex items-start gap-2 rounded-lg border border-default bg-elevated/50 p-2.5"
        >
          <UIcon name="i-lucide-git-branch" class="mt-0.5 size-4 shrink-0 text-primary" />
          <div class="min-w-0 text-[11px] leading-4 text-muted">
            <template v-if="props.originIsMine">
              <p class="font-medium text-highlighted">
                {{ t('marketplace.publish.updateOf', { version: props.origin.version }) }}
              </p>
              <p>{{ t('marketplace.publish.updateNote') }}</p>
            </template>
            <template v-else>
              <p class="font-medium text-highlighted">
                {{ t('marketplace.publish.remakeOf', {
                  name: props.origin.authorUsername || t('community.post.unnamed'),
                  version: props.origin.version
                }) }}
              </p>
              <p>
                {{ t('marketplace.publish.remakeNote', {
                  origin: props.origin.originAuthorUsername || props.origin.authorUsername
                }) }}
              </p>
            </template>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <label class="text-[11px] font-medium text-muted">{{ t('marketplace.publish.descriptionLabel') }}</label>
          <UTextarea
            v-model="description"
            :rows="2"
            autoresize
            size="sm"
            :placeholder="t('marketplace.publish.descriptionPlaceholder')"
          />
        </div>

        <div class="flex items-center gap-2">
          <USelect
            v-model="category"
            :items="categoryItems"
            value-key="value"
            size="sm"
            class="w-40 shrink-0"
            :aria-label="t('marketplace.publish.categoryLabel')"
          />
          <UInput
            v-model="tagsText"
            size="sm"
            class="min-w-0 flex-1"
            :placeholder="t('marketplace.publish.tagsPlaceholder')"
            :aria-label="t('marketplace.publish.tagsLabel')"
          />
        </div>

        <div v-if="canShareToFeed" class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
          <USwitch
            v-model="shareToFeed"
            size="sm"
            :label="t('marketplace.publish.shareToFeed')"
            :description="t('marketplace.publish.shareToFeedHint')"
          />
          <UTextarea
            v-if="shareToFeed"
            v-model="body"
            :rows="2"
            autoresize
            size="sm"
            :placeholder="t('marketplace.publish.bodyPlaceholder')"
          />
        </div>

        <p class="text-[11px] leading-4 text-dimmed">
          {{ t(props.kind === 'bot' ? 'marketplace.publish.botPrivacyNote' : 'marketplace.publish.privacyNote') }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="soft"
          :disabled="props.publishing"
          @click="emit('update:open', false)"
        />
        <UButton
          :label="props.origin ? t('marketplace.publish.publishUpdate') : t('marketplace.publish.publish')"
          icon="i-lucide-upload"
          color="primary"
          :loading="props.publishing"
          @click="onPublish"
        />
      </div>
    </template>
  </UiModal>
</template>
