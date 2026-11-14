<script setup lang="ts">
// A room's pinned live screen (0212), watched as a spectator: the owner's widgets laid out as
// on their screen, each running in a spectator sandbox (market reads only — none of the
// viewer's connections, AI, wallet or storage). Collapsible, so the chat stays usable.
import type { ChatRoomSummary } from '~/composables/community/useChatRooms'
import { useRoomScreen } from '~/composables/community/useRoomScreen'
import { versionFiles } from '~/widgets/files'

const props = defineProps<{ room: ChatRoomSummary, canModerate: boolean }>()
const emit = defineEmits<{ detach: [] }>()

const { t } = useI18n({ useScope: 'global' })
const roomId = computed(() => (props.room.screenSessionId ? props.room.id : null))
const screen = useRoomScreen(roomId)
const collapsed = ref(false)
</script>

<template>
  <div v-if="roomId && !screen.absent.value" class="shrink-0 border-b border-default" data-testid="room-screen">
    <div class="flex items-center gap-2 bg-elevated/40 px-3 py-1.5">
      <UIcon name="i-lucide-monitor" class="size-3.5 shrink-0 text-primary" />
      <p class="min-w-0 flex-1 truncate text-xs font-medium text-default">
        {{ screen.title.value || t('community.chat.screen.title') }}
        <span class="font-normal text-dimmed"> · {{ t('community.chat.screen.watching') }}</span>
      </p>
      <UButton
        v-if="canModerate"
        size="3xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-unlink"
        :aria-label="t('community.chat.screen.detach')"
        @click="emit('detach')"
      />
      <UButton
        size="3xs"
        color="neutral"
        variant="ghost"
        square
        :icon="collapsed ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
        :aria-label="collapsed ? t('community.chat.screen.show') : t('community.chat.screen.hide')"
        @click="collapsed = !collapsed"
      />
    </div>
    <div v-if="!collapsed" class="relative aspect-video max-h-[44vh] w-full overflow-hidden bg-default">
      <div v-if="screen.loading.value && !screen.widgets.value.length" class="absolute inset-0 flex items-center justify-center">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
      </div>
      <p v-else-if="!screen.widgets.value.length" class="absolute inset-0 flex items-center justify-center text-xs text-dimmed">
        {{ t('community.chat.screen.empty') }}
      </p>
      <div
        v-for="w in screen.widgets.value"
        :key="w.placement.id"
        class="absolute overflow-hidden rounded-lg ring-1 ring-default"
        :style="{ left: `${w.placement.fx * 100}%`, top: `${w.placement.fy * 100}%`, width: `${w.placement.fw * 100}%`, height: `${w.placement.fh * 100}%` }"
        data-testid="room-screen-widget"
      >
        <WidgetsRuntime
          v-if="w.version"
          :code="w.version.code"
          :files="versionFiles(w.version)"
          :widget-id="`room-screen-${room.id}-${w.placement.id}`"
          :title="w.placement.title"
          spectator
          embeds-inert
          stats="off"
        />
        <div v-else class="flex h-full items-center justify-center text-[11px] text-dimmed">{{ w.placement.title }}</div>
      </div>
    </div>
  </div>
</template>
