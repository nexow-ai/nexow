<script setup lang="ts">
const { addWidget } = useDashboards()
const { connectorsOpen } = useConnectorsPanel()
const { libraryOpen } = useWidgetLibrary()
const { accountOpen } = useAccount()
const { communityOpen } = useCommunity()
const { settingsOpen } = useSettings()
const { kbdsFor } = useShortcutConfig()

const colorMode = useColorMode()
const { prefs, toggleMode } = useAppearance()
const isDark = computed(() => colorMode.value === 'dark')
</script>

<template>
  <header
    class="relative z-50 flex h-9 shrink-0 items-center gap-3 border-b border-default bg-default/80 px-3 backdrop-blur"
  >
    <!-- Brand (full wordmark / square icon / hidden, per Appearance settings) -->
    <template v-if="prefs.logo !== 'none'">
      <div class="flex shrink-0 items-center pr-1">
        <UColorModeImage
          v-if="prefs.logo === 'full'"
          light="/logo-black.png"
          dark="/logo-white.png"
          alt="Nexow"
          class="h-7 w-auto"
        />
        <img v-else src="/favicon.png" alt="Nexow" class="h-7 w-auto">
      </div>

      <div class="h-6 w-px bg-default" />
    </template>

    <!-- Screen tabs -->
    <ScreenTabs />

    <!-- Actions -->
    <div class="flex shrink-0 items-center gap-2">
      <ConnectorsMenu />
      <UTooltip :text="$t('header.addWidget')" :kbds="kbdsFor('add-widget')">
        <UButton
          icon="i-lucide-plus"
          size="xs"
          :label="$t('header.addWidget')"
          @click="addWidget()"
        />
      </UTooltip>
      <UTooltip :text="$t('header.toggleColorMode')" :kbds="kbdsFor('toggle-color-mode')">
        <UButton
          :icon="isDark ? 'i-lucide-moon' : 'i-lucide-sun'"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.toggleColorMode')"
          @click="toggleMode()"
        />
      </UTooltip>
      <UTooltip :text="$t('header.connectors')" :kbds="kbdsFor('toggle-connectors')">
        <UButton
          icon="i-lucide-plug"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.connectors')"
          :class="connectorsOpen ? 'bg-elevated' : ''"
          @click="connectorsOpen = !connectorsOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.library')" :kbds="kbdsFor('toggle-library')">
        <UButton
          icon="i-lucide-library"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.library')"
          :class="libraryOpen ? 'bg-elevated' : ''"
          @click="libraryOpen = !libraryOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.account')" :kbds="kbdsFor('toggle-account')">
        <UButton
          icon="i-lucide-circle-user"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.account')"
          :class="accountOpen ? 'bg-elevated' : ''"
          @click="accountOpen = !accountOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.community')" :kbds="kbdsFor('toggle-community')">
        <UButton
          icon="i-lucide-users"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.community')"
          :class="communityOpen ? 'bg-elevated' : ''"
          @click="communityOpen = !communityOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.settings')" :kbds="kbdsFor('toggle-settings')">
        <UButton
          icon="i-lucide-settings"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.settings')"
          :class="settingsOpen ? 'bg-elevated' : ''"
          @click="settingsOpen = !settingsOpen"
        />
      </UTooltip>
    </div>
  </header>
</template>
