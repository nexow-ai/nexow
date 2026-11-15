<script setup lang="ts">
// The owner's whole surface for one screen's live session.
//
// Off-state and on-state are the SAME dialog, because they are the same question
// asked at two moments ("who is on this screen?"). Off, picking contacts is what
// starts the session — there is deliberately no "create an empty session, then
// invite" step, which would be a mode with nothing in it that someone has to be
// taught to leave.
//
// A free-tier owner reaches this dialog too. The menu item that opens it is never
// disabled: a disabled item answers nothing, and CollabGateCard both shows the
// feature working and routes to the plans.

import type { CollabErrorKey, CollabMember, CollabSessionInfo } from '~/composables/collab/useScreenCollab'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { absoluteCollabLink } from '~/deeplink/params'
import { finalizeCollabMirror } from '~/sync/collabMirror'
import { notify } from '~/utils/notify'

const props = defineProps<{ dashboard: Dashboard | null; workspaceId: string }>()
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const collab = useScreenCollab()
const access = useCollabAccess()
const friendsStore = useCommunityFriends()
const screens = useCollabScreens()

const session = computed(() => (props.dashboard ? collab.sessionForScreen(props.dashboard.id) : undefined))
const live = computed(() => !!session.value)

const info = ref<CollabSessionInfo | null>(null)
const busy = ref(false)
const addOpen = ref(false)
const search = ref('')
const picked = ref<string[]>([])
const pendingRemove = ref<CollabMember | null>(null)
const confirmEnd = ref(false)
const copied = ref(false)

const members = computed(() => info.value?.members ?? [])
const guests = computed(() => members.value.filter((m) => m.role !== 'owner'))
const seatsUsed = computed(() => guests.value.length)
const seatsLeft = computed(() => access.seatsLeft(seatsUsed.value))

function personName(p: { display_name: string | null; username: string | null }): string {
  return p.display_name || p.username || 'Someone'
}

/** Mutual contacts not already on the screen. Picking from the live roster
 *  rather than from a snapshot means a just-added person leaves the list. */
const addable = computed(() => {
  const taken = new Set(members.value.map((m) => m.id))
  const chosen = new Set(picked.value)
  const q = search.value.trim().toLowerCase()
  return friendsStore.friends.value.filter((p) => {
    if (taken.has(p.id)) return false
    if (!live.value && chosen.has(p.id)) return false
    if (!q) return true
    return `${p.display_name ?? ''} ${p.username ?? ''}`.toLowerCase().includes(q)
  })
})

const pickedPeople = computed(() =>
  picked.value
    .map((id) => friendsStore.friends.value.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => !!p)
)

const statusLabel = computed(() => {
  if (!live.value) return t('collab.modal.statusOff')
  const here = guests.value.length
  return here ? t('collab.modal.statusHere', { count: here }) : t('collab.modal.statusWaiting')
})

function fail(key: CollabErrorKey | undefined, fallback: string) {
  notify({
    level: 'error',
    kind: 'alert',
    source: 'collab',
    title: key ? t(`collab.errors.${key}`) : fallback
  })
}

async function reload() {
  info.value = session.value ? await collab.info(session.value.id) : null
}

watch(open, async (isOpen) => {
  if (!isOpen) {
    picked.value = []
    search.value = ''
    addOpen.value = false
    confirmEnd.value = false
    return
  }
  await Promise.all([collab.refresh(), friendsStore.loadFriends()])
  await reload()
}, { immediate: true })

watch(session, reload)

function togglePick(id: string) {
  picked.value = picked.value.includes(id)
    ? picked.value.filter((p) => p !== id)
    : [...picked.value, id]
}

async function goLive() {
  const dashboard = props.dashboard
  if (!dashboard || busy.value) return
  busy.value = true
  try {
    const res = await collab.startSession({
      dashboardId: dashboard.id,
      workspaceId: props.workspaceId,
      title: dashboard.name,
      memberIds: picked.value
    })
    if (res.error) return fail(res.error, t('collab.toast.startFailed'))
    picked.value = []
    // Tag the screen and attach the two feeds NOW, rather than waiting for the
    // next boot: from this moment the screen's geometry is authoritative in
    // screen_collab_layout, and until it is bound the local tree would keep
    // pushing the same node to workspace_layouts as if nothing had changed.
    if (res.id) {
      // Copy the screen INTO the session before binding it. A new session's
      // projection is empty, and binding this screen to an empty one is what
      // used to remove every widget from the screen being shared. Fail closed: a
      // session we could not fill is ended, and the screen stays as it was.
      if (!(await screens.seed(res.id, dashboard))) {
        await collab.endSession(res.id)
        return fail(undefined, t('collab.toast.startFailed'))
      }
      await screens.join(res.id, (node, fromRow) => {
        // Geometry only from the row we just seeded — never from a placeholder,
        // whose `widgets: []` would empty this screen.
        Object.assign(dashboard, fromRow ? node : {}, {
          id: dashboard.id,
          name: dashboard.name,
          collabId: res.id,
          collabOwned: true
        })
      })
    }
    await reload()
    notify({
      level: 'success',
      kind: 'system',
      source: 'collab',
      title: t('collab.toast.started', { screen: dashboard.name })
    })
    // Partial success is a real outcome: the session is live, some invites
    // bounced. Naming them beats a silent short roster.
    for (const f of res.failed ?? []) {
      const person = friendsStore.friends.value.find((p) => p.id === f.id)
      fail(f.error, t('collab.toast.inviteFailed'))
      if (person) console.warn('[nexow] collab invite failed', person.username, f.error)
    }
  } finally {
    busy.value = false
  }
}

async function onAdd(profileId: string) {
  const current = session.value
  if (!current || busy.value) return
  busy.value = true
  try {
    const { error } = await collab.addMember(current.id, profileId)
    if (error) return fail(error, t('collab.toast.inviteFailed'))
    await reload()
    const person = friendsStore.friends.value.find((p) => p.id === profileId)
    notify({
      level: 'success',
      kind: 'system',
      source: 'collab',
      title: t('collab.toast.invited', {
        name: person ? personName(person) : '',
        screen: props.dashboard?.name ?? ''
      })
    })
  } finally {
    busy.value = false
  }
}

async function onRole(member: CollabMember, role: 'editor' | 'viewer') {
  const current = session.value
  if (!current) return
  const { error } = await collab.setRole(current.id, member.id, role)
  if (error) return fail(error, t('collab.errors.generic'))
  await reload()
  notify({
    level: 'info',
    kind: 'system',
    source: 'collab',
    title: t('collab.toast.roleChanged', { name: member.name, role: t(`collab.tab.roleSuffix.${role}`) })
  })
}

async function onRemove() {
  const current = session.value
  const target = pendingRemove.value
  pendingRemove.value = null
  if (!current || !target) return
  const { error } = await collab.removeMember(current.id, target.id)
  if (error) return fail(error, t('collab.errors.generic'))
  await reload()
  notify({
    level: 'info',
    kind: 'system',
    source: 'collab',
    title: t('collab.toast.removed', { name: target.name })
  })
}

async function onEnd() {
  const current = session.value
  confirmEnd.value = false
  if (!current) return
  // Final mirror sweep BEFORE the row becomes a tombstone: after that the
  // projection is unreadable, and the continuous mirror is up to ~2s behind.
  await finalizeCollabMirror(current.id)
  const { error } = await collab.endSession(current.id)
  if (error) return fail(error, t('collab.errors.generic'))
  await screens.leave(current.id)
  // The screen goes back to being an ordinary one: its geometry is already in
  // the local tree (the projection has been adopting into it all along), so
  // dropping the tags is all that is needed to hand it back to workspace_layouts.
  if (props.dashboard) {
    delete (props.dashboard as { collabId?: string }).collabId
    delete (props.dashboard as { collabOwned?: boolean }).collabOwned
  }
  info.value = null
  notify({ level: 'info', kind: 'system', source: 'collab', title: t('collab.toast.endedOwn') })
}

async function copyLink() {
  const current = session.value
  if (!current || !import.meta.client) return
  const origin = window.location.origin
  try {
    await navigator.clipboard.writeText(absoluteCollabLink(current.id, origin))
    copied.value = true
    setTimeout(() => { copied.value = false }, 1600)
  } catch {
    fail('generic', t('collab.errors.generic'))
  }
}

// --- guest AI budget --------------------------------------------------------
const budget = computed({
  get: () => session.value?.aiBudget ?? 0,
  set: (value: number) => {
    const current = session.value
    if (current) void collab.setSettings(current.id, { aiBudget: Math.max(0, Math.round(value)) })
  }
})

const guestAi = computed({
  get: () => session.value?.guestAiEnabled !== false,
  set: (value: boolean) => {
    const current = session.value
    if (current) void collab.setSettings(current.id, { guestAi: value })
  }
})

const spent = computed(() => session.value?.aiSpent ?? 0)
const budgetPct = computed(() => {
  const total = session.value?.aiBudget ?? 0
  return total > 0 ? Math.min(100, Math.round((spent.value / total) * 100)) : 0
})
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('collab.modal.title', { name: dashboard?.name ?? '' })"
    :ui="{ content: 'sm:max-w-lg' }"
  >
    <template #body>
      <!-- Free tier: the feature, shown rather than described, and one click to
           the plans. -->
      <CollabGateCard v-if="!access.canHost.value" />

      <div v-else class="flex flex-col gap-3">
        <div class="flex items-start justify-between gap-2">
          <p class="flex-1 text-xs leading-relaxed text-muted">
            {{ live ? t('collab.modal.descriptionOn') : t('collab.modal.descriptionOff') }}
          </p>
          <UBadge :color="live ? 'success' : 'neutral'" variant="subtle" size="sm">
            {{ statusLabel }}
          </UBadge>
        </div>

        <!-- ── live: the roster ─────────────────────────────────────────── -->
        <template v-if="live">
          <div class="flex flex-col gap-1">
            <p class="text-[11px] font-medium uppercase tracking-wide text-dimmed">
              {{ t('collab.modal.rosterTitle') }}
            </p>
            <ul class="flex flex-col gap-0.5">
              <li
                v-for="member in members"
                :key="member.id"
                class="flex items-center gap-2 rounded-md px-1.5 py-1"
              >
                <UAvatar :src="member.avatarUrl ?? undefined" :alt="member.name" size="2xs" />
                <span class="min-w-0 flex-1 truncate text-sm text-default">{{ member.name }}</span>

                <template v-if="member.role === 'owner'">
                  <span class="text-[11px] text-dimmed">{{ t('collab.modal.youOwner') }}</span>
                </template>
                <template v-else>
                  <USelectMenu
                    :model-value="member.role"
                    :items="[
                      { label: t('collab.modal.roleEditor'), value: 'editor' },
                      { label: t('collab.modal.roleViewer'), value: 'viewer' }
                    ]"
                    value-key="value"
                    size="xs"
                    class="w-28"
                    @update:model-value="onRole(member, $event as 'editor' | 'viewer')"
                  />
                  <UButton
                    icon="i-lucide-x"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    square
                    :aria-label="t('collab.modal.remove')"
                    @click="pendingRemove = member"
                  />
                </template>
              </li>
            </ul>
          </div>

          <UButton
            :label="t('collab.modal.addCta')"
            icon="i-lucide-user-plus"
            color="neutral"
            variant="soft"
            size="sm"
            block
            :disabled="seatsLeft === 0"
            @click="addOpen = !addOpen"
          />
        </template>

        <!-- ── picker (both states) ─────────────────────────────────────── -->
        <div v-if="!live || addOpen" class="flex flex-col gap-1.5">
          <p class="text-[11px] font-medium uppercase tracking-wide text-dimmed">
            {{ t('collab.modal.addTitle') }}
          </p>
          <UInput
            v-model="search"
            icon="i-lucide-search"
            size="sm"
            :placeholder="t('collab.modal.searchPlaceholder')"
          />
          <div class="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
            <p v-if="!addable.length" class="px-2 py-1 text-xs text-dimmed">
              {{ t('collab.modal.noFriends') }}
            </p>
            <button
              v-for="person in addable"
              :key="person.id"
              type="button"
              class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition hover:bg-elevated"
              :disabled="busy"
              @click="live ? onAdd(person.id) : togglePick(person.id)"
            >
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="2xs" />
              <span class="min-w-0 flex-1 truncate text-sm text-default">{{ personName(person) }}</span>
              <UIcon name="i-lucide-plus" class="size-3.5 shrink-0 text-dimmed" />
            </button>
          </div>

          <!-- Off-state: what you're about to go live with. -->
          <div v-if="!live && pickedPeople.length" class="flex flex-wrap gap-1 pt-0.5">
            <button
              v-for="person in pickedPeople"
              :key="person.id"
              type="button"
              class="inline-flex items-center gap-1 rounded-full bg-elevated px-1.5 py-0.5 text-[11px] text-default"
              @click="togglePick(person.id)"
            >
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="3xs" />
              <span class="max-w-24 truncate">{{ personName(person) }}</span>
              <UIcon name="i-lucide-x" class="size-2.5" />
            </button>
          </div>
        </div>

        <!-- ── guest credits ────────────────────────────────────────────── -->
        <div v-if="live" class="flex flex-col gap-1.5 rounded-lg border border-default p-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-medium uppercase tracking-wide text-dimmed">
              {{ t('collab.budget.title') }}
            </span>
            <USwitch v-model="guestAi" size="xs" />
          </div>
          <p class="text-[11px] leading-snug text-dimmed">
            {{ guestAi ? t('collab.budget.toggleHint') : t('collab.budget.off') }}
          </p>
          <template v-if="guestAi">
            <div class="flex items-center gap-2">
              <span class="shrink-0 text-[11px] text-muted">{{ t('collab.budget.capLabel') }}</span>
              <UInput v-model.number="budget" type="number" size="xs" :min="0" :step="500" class="w-28" />
            </div>
            <div class="h-1 overflow-hidden rounded-full bg-elevated">
              <div class="h-full bg-primary transition-all" :style="{ width: `${budgetPct}%` }" />
            </div>
            <p class="text-[10px] text-dimmed">
              {{ t('collab.budget.used', { used: spent, total: session?.aiBudget ?? 0 }) }}
            </p>
          </template>
        </div>

        <!-- ── footer ───────────────────────────────────────────────────── -->
        <div class="flex items-center justify-between gap-2 border-t border-default pt-2">
          <span class="text-[11px] text-dimmed">
            {{ seatsLeft === 0 && live
              ? t('collab.modal.seatsFull')
              : t('collab.modal.seats', { used: seatsUsed, total: access.seatLimit.value }) }}
          </span>
          <div class="flex items-center gap-1.5">
            <UButton
              v-if="live"
              :label="copied ? t('collab.modal.copyLink') : t('collab.modal.copyLink')"
              :icon="copied ? 'i-lucide-check' : 'i-lucide-link'"
              color="neutral"
              variant="ghost"
              size="xs"
              @click="copyLink"
            />
            <UButton
              v-if="live"
              :label="t('collab.modal.endAction')"
              color="error"
              variant="ghost"
              size="xs"
              @click="confirmEnd = true"
            />
            <UButton
              v-if="live"
              :label="t('collab.modal.ok')"
              color="primary"
              size="xs"
              @click="open = false"
            />
            <UButton
              v-else
              :label="picked.length ? t('collab.modal.startCta') : t('collab.modal.startCtaEmpty')"
              icon="i-lucide-users"
              color="primary"
              size="sm"
              :loading="busy"
              :disabled="!picked.length || busy"
              @click="goLive"
            />
          </div>
        </div>
        <p v-if="live" class="text-[10px] text-dimmed">{{ t('collab.modal.copyLinkHint') }}</p>
      </div>
    </template>
  </UiModal>

  <UiConfirmModal
    :open="!!pendingRemove"
    :title="t('collab.modal.removeConfirmTitle', { name: pendingRemove?.name ?? '' })"
    :description="t('collab.modal.removeConfirmDesc')"
    :confirm-label="t('collab.modal.remove')"
    confirm-icon="i-lucide-user-minus"
    @confirm="onRemove"
    @update:open="(v: boolean) => { if (!v) pendingRemove = null }"
  />

  <UiConfirmModal
    v-model:open="confirmEnd"
    :title="t('collab.modal.endTitle')"
    :description="t('collab.modal.endDescription')"
    :confirm-label="t('collab.modal.endConfirm')"
    confirm-icon="i-lucide-circle-stop"
    @confirm="onEnd"
  />
</template>
