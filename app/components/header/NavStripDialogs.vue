<script setup lang="ts">
import type { NavStrip } from '~/composables/ui-chrome/useNavStrip'

// The dialogs a strip's menu opens, for whichever list it carries (useNavStrip):
// the close confirmation, plus — for screens — the public-link manager and the
// live-collaboration invite.
const props = defineProps<{ strip: NavStrip }>()
const { pendingRemove, shareTarget, collabTarget } = props.strip
const { activeWorkspace } = useDashboards()

// By name: the template would hand over the unwrapped value, not the ref.
const targets = { pendingRemove, shareTarget, collabTarget }
function onOpen(key: keyof typeof targets, open: boolean) {
  if (!open) targets[key].value = null
}
</script>

<template>
  <UiConfirmModal
    :open="!!pendingRemove"
    :title="$t(`${strip.ns}.closeTitle`)"
    :description="pendingRemove ? strip.closeDescription(pendingRemove) : ''"
    :confirm-label="$t(`${strip.ns}.closeConfirm`)"
    @update:open="onOpen('pendingRemove', $event)"
    @confirm="strip.confirmRemove"
  />

  <!-- Manage an existing public-profile copy only. New shares go through
       MarketplaceShareHost → ShareAssetModal (marketplace + community). -->
  <ShareScreenModal
    v-if="shareTarget"
    :open="!!shareTarget"
    :dashboard="shareTarget"
    @update:open="onOpen('shareTarget', $event)"
  />

  <!-- Live collaboration: named contacts on an editable canvas. -->
  <CollabInviteModal
    v-if="collabTarget"
    :open="!!collabTarget"
    :dashboard="collabTarget"
    :workspace-id="activeWorkspace.id"
    @update:open="onOpen('collabTarget', $event)"
  />
</template>
