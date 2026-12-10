<script setup lang="ts">
// A widget listing on the full-window try stage (CommunityWidgetTryStage): its
// install buttons in the top bar and its pitch — creator, price, description, what
// it connects to — in the drawer. The listing page owns the install path and the
// purchase gate; this only asks for them (`action`).
import { formatUsdc } from '~/marketplace/usdc'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { AssetDetail } from '~/composables/marketplace/useMarketplaceAssets'

const open = defineModel<boolean>('open', { default: false })

defineProps<{
  item: AssetDetail
  artifact: WidgetArtifact
  authorName: string
  authorHandle: string
  venues: { id: string; name: string }[]
  busy: boolean
  /** Bots, agents and themes install into one place: one button. */
  singleTarget: boolean
  /** Open with the drawer out on this tab (a catalogue card opens on its details). */
  initialTab?: 'details' | 'comments' | null
  dismissible?: boolean
  /** What this visit already installed: each button turns into "Added" — pressing
   *  Add again used to drop one more copy on the screen each time. */
  added?: ('canvas' | 'library')[]
}>()

const emit = defineEmits<{
  action: [target: 'canvas' | 'library']
  /** "See the full listing": back to the page behind the stage. */
  fullListing: []
}>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <CommunityWidgetTryStage
    v-model:open="open"
    :title="item.title"
    :artifact="artifact"
    :preview-id="`${item.assetId}:try`"
    :author-name="authorName"
    :author-avatar="item.authorAvatarUrl"
    :post-id="item.postId ?? null"
    :initial-tab="initialTab ?? null"
    :dismissible="dismissible"
  >
    <template #actions>
      <UButton
        v-if="!singleTarget"
        :label="t('community.artifact.add')"
        icon="i-lucide-bookmark"
        color="neutral"
        variant="outline"
        size="sm"
        class="hidden sm:inline-flex"
        :loading="busy"
        :disabled="busy || added?.includes('library')"
        data-testid="try-save"
        @click="emit('action', 'library')"
      />
      <UButton
        :icon="added?.includes(singleTarget ? 'library' : 'canvas') ? 'i-lucide-check' : 'i-lucide-plus'"
        :label="added?.includes(singleTarget ? 'library' : 'canvas') ? t('community.tryStage.added') : t('community.tryStage.addToScreen')"
        color="primary"
        size="sm"
        :loading="busy"
        :disabled="busy || added?.includes(singleTarget ? 'library' : 'canvas')"
        data-testid="try-add-to-screen"
        @click="emit('action', singleTarget ? 'library' : 'canvas')"
      />
    </template>
    <template #details>
      <div class="flex flex-col gap-3 p-4">
        <div class="flex items-center gap-2.5">
          <UAvatar :src="item.authorAvatarUrl ?? undefined" :alt="authorName" size="md" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-highlighted">{{ authorName }}</p>
            <p v-if="authorHandle" class="truncate text-xs text-muted">@{{ authorHandle }}</p>
          </div>
          <p class="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums text-highlighted">
            <UiSolanaMark v-if="item.priceUsdc > 0" :size="13" />
            {{ item.priceUsdc > 0 ? formatUsdc(item.priceUsdc) : t('marketplace.free') }}
          </p>
        </div>
        <p v-if="item.description" class="whitespace-pre-line text-sm leading-6 text-muted">{{ item.description }}</p>
        <div v-if="venues.length" class="flex flex-wrap items-center gap-1.5">
          <span class="text-xs text-dimmed">{{ t('marketplace.item.connects') }}</span>
          <span
            v-for="v in venues"
            :key="v.id"
            class="inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-xs font-medium text-muted"
          >{{ v.name }}</span>
        </div>
        <UButton
          :label="t('community.tryStage.fullListing')"
          icon="i-lucide-store"
          color="neutral"
          variant="link"
          size="sm"
          class="-ms-2 w-fit"
          @click="emit('fullListing')"
        />
      </div>
    </template>
  </CommunityWidgetTryStage>
</template>
