<script setup lang="ts">
// The "Send to a friend or a group" picker (useForwardPost). Groups first, then the
// people the viewer may message (canDm: they follow back), filterable; tick one or
// several, add a note if you like, send. Mounted once, by the dock.
import { canDm } from '~/composables/community/useCommunityFriends'
import type { ForwardTarget } from '~/composables/community/useForwardPost'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { open, payload, send } = useForwardPost()
const friendsStore = useCommunityFriends()
const dmGroups = useDmGroups()

const query = ref('')
const note = ref('')
const picked = ref<Set<string>>(new Set())
const sending = ref(false)

watch(open, (isOpen) => {
  if (!isOpen) return
  query.value = ''
  note.value = ''
  picked.value = new Set()
  void friendsStore.ensureFriendsLoaded()
  if (!dmGroups.groups.value.length) void dmGroups.load()
})

const key = (target: ForwardTarget) => `${target.kind}:${target.id}`
const matches = (text: string | null | undefined) => !query.value.trim() || (text ?? '').toLowerCase().includes(query.value.trim().toLowerCase())

const groups = computed(() => dmGroups.groups.value
  .filter((g) => matches(g.title))
  .map((g) => ({ target: { kind: 'group', id: g.id } as ForwardTarget, label: g.title, sub: t('community.forward.group'), avatar: null as string | null })))

const people = computed(() => friendsStore.friends.value
  .filter((p) => canDm(p) && (matches(p.display_name) || matches(p.username)))
  .map((p) => ({ target: { kind: 'friend', id: p.id } as ForwardTarget, label: p.display_name || p.username || '—', sub: p.username ? `@${p.username}` : '', avatar: p.avatar_url })))

const rows = computed(() => [...groups.value, ...people.value])

function toggle(target: ForwardTarget) {
  const next = new Set(picked.value)
  const k = key(target)
  if (next.has(k)) next.delete(k)
  else next.add(k)
  picked.value = next
}

async function submit() {
  const targets = rows.value.map((r) => r.target).filter((target) => picked.value.has(key(target)))
  if (!targets.length || sending.value) return
  sending.value = true
  try {
    const { sent, failed } = await send(targets, note.value)
    if (sent) notify({ level: 'success', title: t('community.forward.sent', { n: sent }, sent), force: true })
    if (failed) notify({ level: 'error', title: t('community.forward.failed', { n: failed }, failed), force: true })
    if (!failed) open.value = false
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <UiModal
    v-if="auth.isAuthenticated.value"
    v-model:open="open"
    :title="t('community.forward.title')"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <p v-if="payload?.preview" class="line-clamp-2 rounded-lg bg-elevated/60 px-3 py-2 text-[12px] text-muted">
          {{ payload.preview }}
        </p>
        <UInput
          v-model="query"
          icon="i-lucide-search"
          size="sm"
          :placeholder="t('community.forward.search')"
          :aria-label="t('community.forward.search')"
        />
        <ul v-if="rows.length" class="-mx-1 flex max-h-72 flex-col overflow-y-auto" data-testid="forward-targets">
          <li v-for="row in rows" :key="key(row.target)">
            <button
              type="button"
              class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-elevated/70"
              :aria-pressed="picked.has(key(row.target))"
              :data-target="key(row.target)"
              @click="toggle(row.target)"
            >
              <UAvatar v-if="row.target.kind === 'friend'" :src="row.avatar ?? undefined" :alt="row.label" size="sm" />
              <span v-else class="grid size-8 place-items-center rounded-full bg-primary/15 text-primary">
                <UIcon name="i-lucide-users" class="size-4" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[13px] font-semibold text-highlighted">{{ row.label }}</span>
                <span v-if="row.sub" class="block truncate text-[11px] text-dimmed">{{ row.sub }}</span>
              </span>
              <UIcon
                :name="picked.has(key(row.target)) ? 'i-lucide-circle-check' : 'i-lucide-circle'"
                class="size-5 shrink-0"
                :class="picked.has(key(row.target)) ? 'text-primary' : 'text-dimmed'"
              />
            </button>
          </li>
        </ul>
        <p v-else class="py-6 text-center text-[13px] text-muted">{{ t('community.forward.empty') }}</p>
        <UTextarea
          v-model="note"
          :rows="2"
          autoresize
          :maxrows="5"
          :placeholder="t('community.forward.note')"
          :aria-label="t('community.forward.note')"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end">
        <UButton
          icon="i-lucide-send"
          :label="t('community.forward.send', { n: picked.size }, picked.size)"
          :disabled="!picked.size"
          :loading="sending"
          data-action="forward-send"
          @click="submit"
        />
      </div>
    </template>
  </UiModal>
</template>
