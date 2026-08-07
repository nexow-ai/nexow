<script setup lang="ts">
// The PUBLIC WIDGET badge: the header disclosure for a widget whose code uses
// ctx.room (the audience-scoped shared live board) and/or ctx.wallet
// (transaction proposals). One place that makes the sharing, privacy and
// transaction risks legible BEFORE anything happens: who the live room is
// shared with, that joining reveals your name/avatar to participants, and that
// the widget can propose real-money transactions (each individually approved).
//
// For the room OWNER (the author of the published lineage) the popover is also
// the control surface: enable/disable the live room and pick its audience —
// everyone / followers / friends / one of their friend-tag groups (0127).
//
// Same detection stance as UsageBadge (shown only when the code actually uses
// the capability) and the same hover-popover primitive as ConnectionsIcons.
import { computed, ref, watch } from 'vue'
import { getActiveVersion, getWidgetRecord } from '~/widgets/db'
import { detectsRoomUsage, detectsWalletUsage } from '~/connections/scanWidgetCode'
import { useWidgetRoomGrants } from '~/composables/widgets/useWidgetRoomGrants'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useFriendTags } from '~/composables/community/useFriendTags'
import type { Database, Json } from '~/types/database.types'

const props = defineProps<{ widgets: { id: string; title: string }[] }>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const roomGrants = useWidgetRoomGrants()
const rerender = useWidgetRerender()
const friendTags = useFriendTags()

const usesRoom = ref(false)
const usesWallet = ref(false)
/** The first room-using widget's identity — what the info/config RPCs key on. */
const lineageId = ref<string | null>(null)
const flaggedWidgetId = ref<string | null>(null)

interface RoomInfo {
  enabled: boolean
  audience: string | null
  audienceTag: string | null
  canJoin: boolean
  canConfigure: boolean
}

const info = ref<RoomInfo | null>(null)
const busy = ref(false)
const configError = ref(false)

function parseInfo(data: Json | null): RoomInfo | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const r = data as Record<string, unknown>
  return {
    enabled: r.enabled === true,
    audience: typeof r.audience === 'string' ? r.audience : null,
    audienceTag: typeof r.audienceTag === 'string' ? r.audienceTag : null,
    canJoin: r.canJoin === true,
    canConfigure: r.canConfigure === true
  }
}

async function loadInfo() {
  if (!lineageId.value) {
    info.value = null
    return
  }
  const { data, error } = await supabase.rpc('widget_room_info', { p_lineage: lineageId.value })
  info.value = error ? null : parseInfo(data)
}

async function check() {
  const results = await Promise.all(
    props.widgets.map(async (w) => {
      const [record, version] = await Promise.all([getWidgetRecord(w.id), getActiveVersion(w.id)])
      const code = version?.code ?? ''
      return {
        id: w.id,
        room: detectsRoomUsage(code),
        wallet: detectsWalletUsage(code),
        lineage: record?.lineage?.id ?? null
      }
    })
  )
  usesRoom.value = results.some((r) => r.room)
  usesWallet.value = results.some((r) => r.wallet)
  const first = results.find((r) => r.room) ?? results.find((r) => r.wallet) ?? null
  flaggedWidgetId.value = first?.id ?? null
  lineageId.value = first?.lineage ?? null
  configError.value = false
  await loadInfo()
}

watch(() => props.widgets.map((w) => w.id).join('|'), check, { immediate: true })

const flagged = computed(() => usesRoom.value || usesWallet.value)
const joined = computed(() =>
  flaggedWidgetId.value ? roomGrants.grants(flaggedWidgetId.value).value.room : false
)

const audienceText = computed(() => {
  switch (info.value?.audience) {
    case 'everyone': return t('widget.publicBadge.audienceEveryone')
    case 'followers': return t('widget.publicBadge.audienceFollowers')
    case 'friends': return t('widget.publicBadge.audienceFriends')
    case 'friend_tag': return t('widget.publicBadge.audienceTag')
    default: return ''
  }
})

/** Owner audience choices; the friend-tag rung only appears when the owner has
 *  tags in use — offering "Group" with nothing to pick is a dead end. */
const audienceChoices = computed(() => {
  const out: { value: string; label: string; tag?: string }[] = [
    { value: 'everyone', label: t('widget.publicBadge.owner.everyone') },
    { value: 'followers', label: t('widget.publicBadge.owner.followers') },
    { value: 'friends', label: t('widget.publicBadge.owner.friends') }
  ]
  for (const tag of friendTags.usedTags.value) {
    out.push({ value: 'friend_tag', label: `#${tag}`, tag })
  }
  return out
})

function isActiveChoice(choice: { value: string; tag?: string }): boolean {
  if (!info.value?.enabled) return false
  if (info.value.audience !== choice.value) return false
  return choice.value !== 'friend_tag' || info.value.audienceTag === choice.tag
}

async function configure(enabled: boolean, audience?: string, tag?: string) {
  if (!lineageId.value || busy.value) return
  busy.value = true
  configError.value = false
  try {
    const { data, error } = await supabase.rpc('widget_room_configure', {
      p_lineage: lineageId.value,
      p_enabled: enabled,
      p_audience: audience ?? info.value?.audience ?? 'everyone',
      p_tag: tag ?? (audience === 'friend_tag' ? info.value?.audienceTag ?? null : null)
    })
    if (error) {
      configError.value = true
    } else {
      info.value = parseInfo(data) ?? info.value
    }
  } finally {
    busy.value = false
  }
}

/** Withdraw this device's join consent and rebuild the frame so presence drops
 *  immediately (a fresh document re-asks before any active room op). */
function leave() {
  const id = flaggedWidgetId.value
  if (!id) return
  roomGrants.revoke(id)
  rerender.rerender(id)
}

function onOpen(open: boolean) {
  if (!open) return
  void loadInfo()
  if (info.value?.canConfigure ?? true) void friendTags.ensureLoaded()
}

const popoverContent = { side: 'bottom' as const, align: 'start' as const, sideOffset: 6 }
</script>

<template>
  <UPopover
    v-if="flagged"
    mode="hover"
    enable-touch
    :open-delay="200"
    :close-delay="100"
    :content="popoverContent"
    :ui="{ content: 'w-72 p-2' }"
    @update:open="onOpen"
  >
    <span
      class="relative flex size-4 shrink-0 items-center justify-center rounded-sm bg-elevated text-primary"
      :aria-label="t('widget.publicBadge.title')"
      @pointerdown.stop
    >
      <UIcon name="i-lucide-radio" class="size-2.5" />
      <span
        v-if="usesWallet"
        class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning"
        aria-hidden="true"
      />
    </span>

    <template #content>
      <div class="flex flex-col gap-2 p-1">
        <div class="flex items-start gap-2">
          <UIcon name="i-lucide-radio" class="mt-0.5 size-3.5 shrink-0 text-primary" />
          <div class="min-w-0 flex-1">
            <p class="text-[12px] font-medium text-highlighted">{{ t('widget.publicBadge.title') }}</p>
            <p v-if="usesRoom" class="mt-0.5 text-[11px] leading-snug text-dimmed">
              {{ t('widget.publicBadge.body') }}
            </p>
            <p v-if="usesRoom && info?.enabled && audienceText" class="mt-1 text-[11px] leading-snug text-muted">
              {{ t('widget.publicBadge.audienceLabel') }}:
              <span class="font-medium text-highlighted">{{ audienceText }}</span>
            </p>
            <p v-else-if="usesRoom" class="mt-1 text-[11px] leading-snug text-dimmed">
              {{ t('widget.publicBadge.inactive') }}
            </p>
          </div>
        </div>

        <div v-if="usesWallet" class="flex items-start gap-2 border-t border-default pt-2">
          <UIcon name="i-lucide-wallet" class="mt-0.5 size-3.5 shrink-0 text-warning" />
          <div class="min-w-0 flex-1">
            <p class="text-[12px] font-medium text-highlighted">{{ t('widget.publicBadge.walletTitle') }}</p>
            <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ t('widget.publicBadge.walletBody') }}</p>
          </div>
        </div>

        <div v-if="joined" class="flex items-center justify-between gap-2 border-t border-default pt-2">
          <p class="text-[11px] leading-snug text-dimmed">{{ t('widget.publicBadge.joined') }}</p>
          <UButton
            size="xs"
            color="neutral"
            variant="soft"
            :label="t('widget.publicBadge.leave')"
            @click="leave"
          />
        </div>

        <div v-if="info?.canConfigure" class="border-t border-default pt-2">
          <div class="flex items-center justify-between gap-2">
            <p class="text-[11px] font-medium text-highlighted">{{ t('widget.publicBadge.owner.heading') }}</p>
            <UButton
              size="xs"
              :color="info.enabled ? 'neutral' : 'primary'"
              :variant="info.enabled ? 'soft' : 'solid'"
              :loading="busy"
              :label="info.enabled ? t('widget.publicBadge.owner.disable') : t('widget.publicBadge.owner.enable')"
              @click="configure(!info.enabled)"
            />
          </div>
          <template v-if="info.enabled">
            <p class="mt-1.5 text-[10px] uppercase tracking-wide text-dimmed">
              {{ t('widget.publicBadge.owner.audience') }}
            </p>
            <div class="mt-1 flex flex-wrap gap-1">
              <UButton
                v-for="choice in audienceChoices"
                :key="choice.value + (choice.tag ?? '')"
                size="xs"
                :color="isActiveChoice(choice) ? 'primary' : 'neutral'"
                :variant="isActiveChoice(choice) ? 'solid' : 'soft'"
                :disabled="busy"
                :label="choice.label"
                @click="configure(true, choice.value, choice.tag)"
              />
            </div>
          </template>
          <p v-if="configError" class="mt-1 text-[11px] text-error">
            {{ t('widget.publicBadge.owner.failed') }}
          </p>
        </div>
        <p v-else-if="usesRoom && !info?.enabled && lineageId === null" class="border-t border-default pt-2 text-[11px] leading-snug text-dimmed">
          {{ t('widget.publicBadge.owner.notPublished') }}
        </p>
      </div>
    </template>
  </UPopover>
</template>
