<script setup lang="ts">
const { addWidget } = useDashboards()
const { libraryOpen } = useWidgetLibrary()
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
      <UTooltip text="Add widget" :kbds="kbdsFor('add-widget')">
        <UButton
          icon="i-lucide-plus"
          size="xs"
          label="Add widget"
          @click="addWidget()"
        />
      </UTooltip>
      <UTooltip text="Toggle color mode" :kbds="kbdsFor('toggle-color-mode')">
        <UButton
          :icon="isDark ? 'i-lucide-moon' : 'i-lucide-sun'"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          aria-label="Toggle color mode"
          @click="toggleMode()"
        />
      </UTooltip>
      <UTooltip text="Widget library" :kbds="kbdsFor('toggle-library')">
        <UButton
          icon="i-lucide-library"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          aria-label="Widget library"
          :class="libraryOpen ? 'bg-elevated' : ''"
          @click="libraryOpen = !libraryOpen"
        />
      </UTooltip>
      <UTooltip text="Settings" :kbds="kbdsFor('toggle-settings')">
        <UButton
          icon="i-lucide-settings"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          aria-label="Settings"
          :class="settingsOpen ? 'bg-elevated' : ''"
          @click="settingsOpen = !settingsOpen"
        />
      </UTooltip>
    </div>
  </header>
</template>
