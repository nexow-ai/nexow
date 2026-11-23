// The community's two full-page views, as the sibling sections of one page: the
// Explore mosaic (/community) and the Feed timeline (/community/feed). Both sit under
// the shell's single Community entry, so without these the reader had no way to tell
// which one they were on, and the only way across was a button on one side.
import type { ShellSection } from '~/components/shell/PageHeader.vue'

export function useCommunitySections() {
  const { t } = useI18n({ useScope: 'global' })
  const sections = computed<ShellSection[]>(() => [
    { to: '/community', label: t('community.sections.explore'), icon: 'i-lucide-layout-grid' },
    { to: '/community/feed', label: t('community.sections.feed'), icon: 'i-lucide-rows-3' }
  ])
  return { sections, label: computed(() => t('community.sections.label')) }
}
