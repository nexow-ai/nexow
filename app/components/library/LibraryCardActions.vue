<script setup lang="ts">
// A Library card's footer: one labelled main action — See (the widget is on a screen),
// Add or Resume — then filing and a ⋯ menu (install, publish, duplicate, delete last).
// Six bare 12px icons in a row used to read as noise and were hard to hit.
import type { DropdownMenuItem } from '@nuxt/ui'

defineProps<{
  folderItems: DropdownMenuItem[][]
  menuItems: DropdownMenuItem[][]
  /** The screen the card's widget is on, or null when it is on none. */
  screenName: string | null
  draft: boolean
}>()

const emit = defineEmits<{ see: []; primary: [] }>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="flex w-full items-center gap-0.5">
    <UDropdownMenu :items="folderItems" size="xs">
      <UButton
        icon="i-lucide-folder-input"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="lib-card-secondary"
        :aria-label="t('library.org.folders')"
        data-testid="card-folders"
        @click.stop
      />
    </UDropdownMenu>
    <UDropdownMenu :items="menuItems" size="xs" :content="{ align: 'start' }">
      <UButton
        icon="i-lucide-ellipsis"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="lib-card-secondary"
        :aria-label="t('library.cardMore')"
        data-testid="card-more"
        @click.stop
      />
    </UDropdownMenu>
    <UButton
      v-if="screenName"
      icon="i-lucide-locate-fixed"
      :label="t('library.seeOnScreen')"
      color="primary"
      variant="solid"
      size="xs"
      class="ml-auto rounded-full px-2.5"
      :aria-label="t('library.seeOnScreenOf', { screen: screenName })"
      data-testid="card-see-on-screen"
      @click.stop="emit('see')"
    />
    <UButton
      v-else
      :icon="draft ? 'i-lucide-play' : 'i-lucide-plus'"
      :label="draft ? t('library.resumeShort') : t('library.addShort')"
      color="primary"
      variant="solid"
      size="xs"
      class="ml-auto rounded-full px-2.5"
      :aria-label="draft ? t('library.resumeDraft') : t('library.addCopyToCanvas')"
      @click.stop="emit('primary')"
    />
  </div>
</template>
