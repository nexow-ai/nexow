<script setup lang="ts">
// "Send privately": pick one person, snapshot the widget for them (0156
// share_widget_direct), and message them its link. Nothing is posted. The same
// flow as the mobile app's sendWidgetPrivately — the recipient list is the
// people the viewer may message (they follow the viewer, the public.can_dm
// rule the Messages popup already follows), and the thread opens on success so
// the sender sees the card they just sent.
//
// Mounted once beside MarketplaceShareHost; widget surfaces call
// useSendWidgetPrivately().start(widget).
import { canDm, type RelationPerson } from '~/composables/community/useCommunityFriends'
import { SendWidgetError, type SendWidgetProblem } from '~/composables/share/useSendWidgetPrivately'
import { notify } from '~/utils/notify'
import { isCompiledWidget } from '~/widgets/compiled'
import { getWidgetRecord } from '~/widgets/db'

const { t } = useI18n({ useScope: 'global' })
const { target, open, close } = useSendWidgetPrivately()
const { send } = usePrivateWidgetSender()
const friends = useCommunityFriends()
const { openMessagesWith } = useMessagesPopup()

const query = ref('')
const loading = ref(false)
const sendingTo = ref<string | null>(null)
/** Installed from a COMPILED listing: passing it on is the republish its author
 *  said no to — refused here exactly as the share dialog refuses it. */
const compiled = ref(false)

/** Followers are exactly who may be messaged (friends are followers too);
 *  anyone the viewer blocked is left out — the server would refuse them. */
const people = computed<RelationPerson[]>(() => {
  const blocked = new Set(friends.blocked.value.map((p) => p.id))
  return friends.followers.value.filter((p) => canDm(p) && !blocked.has(p.id))
})

const filtered = computed<RelationPerson[]>(() => {
  const q = query.value.trim().toLowerCase().replace(/^@/, '')
  if (!q) return people.value
  return people.value.filter((p) =>
    (p.display_name ?? '').toLowerCase().includes(q) || (p.username ?? '').toLowerCase().includes(q)
  )
})

watch(open, async (isOpen) => {
  if (!isOpen) return
  query.value = ''
  sendingTo.value = null
  compiled.value = false
  loading.value = true
  const widgetId = target.value?.id
  try {
    const [record] = await Promise.all([
      widgetId ? getWidgetRecord(widgetId).catch(() => null) : null,
      friends.loadFollowers(),
      friends.loadBlocked()
    ])
    compiled.value = isCompiledWidget(record)
  } catch {
    // An empty list says what it can; a failed send says the rest.
  } finally {
    loading.value = false
  }
}, { immediate: true })

function personName(person: RelationPerson): string {
  return person.display_name || person.username || t('account.messages.unnamed')
}

function problemText(problem: SendWidgetProblem, detail?: string): string {
  if (problem === 'other') return detail || t('widget.sendPrivately.error.other')
  return t(`widget.sendPrivately.error.${problem}`)
}

async function sendTo(person: RelationPerson) {
  const widget = target.value
  if (!widget || sendingTo.value || compiled.value) return
  sendingTo.value = person.id
  try {
    await send({ recipientId: person.id, widgetId: widget.id, title: widget.title })
    notify({
      level: 'success',
      title: t('widget.sendPrivately.sent', { name: personName(person) }),
      force: true
    })
    close()
    openMessagesWith({
      id: person.id,
      username: person.username,
      display_name: person.display_name,
      avatar_url: person.avatar_url
    })
  } catch (error) {
    const e = error instanceof SendWidgetError ? error : new SendWidgetError('other')
    notify({ level: 'error', title: problemText(e.problem, e.detail), force: true })
  } finally {
    sendingTo.value = null
  }
}
</script>

<template>
  <UiModal
    :open="open"
    :title="t('widget.sendPrivately.title', { title: target?.title || t('community.widgetSharePage.title') })"
    :description="t('widget.sendPrivately.description')"
    @update:open="(v: boolean) => { if (!v) close() }"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <p v-if="compiled" class="flex items-start gap-2 rounded-lg border border-default bg-elevated/40 p-3 text-sm text-muted">
          <UIcon name="i-lucide-shield-alert" class="mt-0.5 size-4 shrink-0" />
          {{ t('widget.sendPrivately.compiled') }}
        </p>

        <template v-else>
          <UInput
            v-model="query"
            icon="i-lucide-search"
            :placeholder="t('widget.sendPrivately.search')"
            :aria-label="t('widget.sendPrivately.search')"
            size="sm"
            class="w-full"
            autofocus
          />

          <div v-if="loading && !people.length" class="flex flex-col gap-2 py-4" aria-busy="true">
            <div v-for="n in 4" :key="n" class="flex items-center gap-2.5">
              <USkeleton class="size-8 shrink-0 rounded-full" />
              <USkeleton class="h-3 w-36 rounded-full" />
            </div>
          </div>

          <div v-else-if="!people.length" class="flex flex-col items-center gap-1 py-8 text-center">
            <UIcon name="i-lucide-user-round-plus" class="size-6 text-dimmed" />
            <p class="text-sm font-medium text-highlighted">{{ t('widget.sendPrivately.emptyTitle') }}</p>
            <p class="max-w-xs text-xs text-dimmed">{{ t('widget.sendPrivately.emptyBody') }}</p>
          </div>

          <p v-else-if="!filtered.length" class="py-6 text-center text-sm text-dimmed">
            {{ t('widget.sendPrivately.noMatch') }}
          </p>

          <ul v-else class="-mx-1 flex max-h-80 flex-col overflow-y-auto">
            <li v-for="person in filtered" :key="person.id">
              <button
                type="button"
                class="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left hover:bg-elevated disabled:opacity-60"
                :disabled="!!sendingTo"
                :aria-label="t('widget.sendPrivately.sendTo', { name: personName(person) })"
                @click="sendTo(person)"
              >
                <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" />
                <span class="min-w-0 flex-1 leading-tight">
                  <span class="block truncate text-sm font-medium text-highlighted">{{ personName(person) }}</span>
                  <span v-if="person.username" class="block truncate text-[11px] text-dimmed">@{{ person.username }}</span>
                </span>
                <UIcon
                  :name="sendingTo === person.id ? 'i-lucide-loader-circle' : 'i-lucide-send'"
                  class="size-4 shrink-0 text-dimmed"
                  :class="{ 'animate-spin': sendingTo === person.id }"
                />
              </button>
            </li>
          </ul>

          <p class="flex items-center gap-1.5 text-[11px] text-dimmed">
            <UIcon name="i-lucide-lock" class="size-3 shrink-0" />
            {{ t('widget.sendPrivately.hint') }}
          </p>
        </template>
      </div>
    </template>
  </UiModal>
</template>
