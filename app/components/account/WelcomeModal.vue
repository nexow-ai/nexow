<script setup lang="ts">
// First-run welcome. Hosts the immersive WelcomeExperience inside UModal's #content
// slot (so we own the whole dark surface — no default header/body chrome). Auto-opens
// only for a signed-out, genuinely-empty install (default workspaces/screens,
// nothing placed, no saved library/groups/connections) that hasn't dismissed it.
// Existing users never see it. Any close path (button, backdrop, Esc) remembers.
import { getLibrary, getGroupLibrary } from '~/widgets/db'
import { listConnections } from '~/connections/connectionDb'
import { useDashboards, isDefaultLayout } from '~/composables/widgets/useDashboards'

const { open, seen, dismiss } = useWelcome()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { workspaces } = useDashboards()

// Synchronous canvas signal: still on the untouched defaults with nothing built.
function canvasIsPristine() {
  return isDefaultLayout(workspaces.value)
}

// Confirm the async stores (library, groups, connections) are empty too. Falls back
// to the canvas signal alone if a store can't be read.
async function isFreshInstall() {
  if (!canvasIsPristine()) return false
  try {
    const [lib, groups, conns] = await Promise.all([getLibrary(), getGroupLibrary(), listConnections()])
    return lib.length === 0 && groups.length === 0 && conns.length === 0
  } catch {
    return true
  }
}

onMounted(async () => {
  if (seen.value || auth.isAuthenticated.value) return
  if (await isFreshInstall()) open.value = true
})

function onOpenChange(v: boolean) {
  if (!v) dismiss()
}

function createAccount() {
  dismiss()
  openAuth('email')
}
</script>

<template>
  <UiModal
    :open="open"
    :close="false"
    scrollable
    :ui="{
      overlay: 'bg-black/80 backdrop-blur-sm',
      content: 'w-[calc(100vw-2rem)] max-w-2xl p-0 rounded-3xl ring-1 ring-white/10 bg-[#06070e] shadow-2xl overflow-hidden'
    }"
    @update:open="onOpenChange"
  >
    <template #content>
      <AccountWelcomeExperience @create="createAccount" @dismiss="dismiss" />
    </template>
  </UiModal>
</template>
