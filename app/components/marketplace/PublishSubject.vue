<script setup lang="ts">
// What is being published, in one card, so a publish dialog is never ambiguous
// about its subject. Shown at the top of every publish form and review screen.
import { ASSET_ICONS, type AssetKind } from '~/marketplace/assetTypes'
import { formatUsdc } from '~/marketplace/usdc'

const props = defineProps<{
  kind: AssetKind
  title: string
  /** What is in the box, one line. */
  summary: string
  /** Shown as a pill when set and positive. */
  priceUsdc?: number
  /** What the version looks like, in place of the kind's icon (see PublishThumbnail). */
  thumbnail?: string | null
}>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5">
    <!-- A widget's picture is a little phone (9:16) like its gallery card; a screen
         or workspace keeps its landscape shape. -->
    <img
      v-if="props.thumbnail"
      :src="props.thumbnail"
      alt=""
      class="shrink-0 rounded-md border border-default bg-elevated/40 object-cover"
      :class="props.kind === 'widget' ? 'aspect-[9/16] h-10' : 'h-8 w-11'"
      data-testid="publish-subject-picture"
    >
    <span
      v-else
      class="flex shrink-0 items-center justify-center rounded-lg bg-primary/10"
      :class="props.kind === 'widget' ? 'aspect-[9/16] h-10' : 'size-8'"
    >
      <UIcon :name="ASSET_ICONS[props.kind]" class="size-4 text-primary" />
    </span>
    <div class="min-w-0 flex-1">
      <p class="truncate text-[12px] font-semibold text-highlighted">{{ props.title }}</p>
      <p class="truncate text-[11px] text-muted">
        {{ t(`marketplace.kinds.${props.kind}`) }} · {{ props.summary }}
      </p>
    </div>
    <span
      v-if="props.priceUsdc && props.priceUsdc > 0"
      class="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary"
    >{{ formatUsdc(props.priceUsdc) }}</span>
  </div>
</template>
