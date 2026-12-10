<script setup lang="ts">
// A saved widget opened from its Library card on the full-window try stage, with the
// card's actions in the top bar: Edit, the ⋯ menu, and See (it is on a screen) or Add.
import type { DropdownMenuItem } from '@nuxt/ui'
import type { LibraryEntry } from '~/widgets/db'
import type { WidgetArtifact } from '~/types/profileFeed'

const open = defineModel<boolean>('open', { default: false })

defineProps<{
  entry: LibraryEntry
  artifact: WidgetArtifact
  menuItems: DropdownMenuItem[][]
  screenName: string | null
}>()

const emit = defineEmits<{ edit: []; see: []; primary: [] }>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <CommunityWidgetTryStage
    v-model:open="open"
    :title="entry.title"
    :artifact="artifact"
    :preview-id="`${entry.id}:library`"
  >
    <template #actions>
      <UButton
        icon="i-lucide-pencil"
        :label="t('library.edit')"
        color="neutral"
        variant="outline"
        size="sm"
        class="hidden sm:inline-flex"
        data-testid="try-edit"
        @click="emit('edit')"
      />
      <UDropdownMenu :items="menuItems" size="sm" :content="{ align: 'end' }">
        <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" size="sm" square :aria-label="t('library.cardMore')" />
      </UDropdownMenu>
      <UButton
        v-if="screenName"
        icon="i-lucide-locate-fixed"
        :label="t('library.seeOnScreenOf', { screen: screenName })"
        color="primary"
        size="sm"
        data-testid="try-see-on-screen"
        @click="emit('see')"
      />
      <UButton
        v-else
        icon="i-lucide-plus"
        :label="t('community.tryStage.addToScreen')"
        color="primary"
        size="sm"
        data-testid="try-add-to-screen"
        @click="emit('primary')"
      />
    </template>
  </CommunityWidgetTryStage>
</template>
