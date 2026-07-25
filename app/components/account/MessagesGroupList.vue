<script setup lang="ts">
// Group DM section shown above the 1:1 inbox: the viewer's groups (newest
// activity first, unread accent) plus the create-group flow — a modal with a
// title and a mutual-contact picker (the create_dm_group RPC enforces the
// contacts rule server-side too).
import { notify } from '~/utils/notify'
import type { DmGroup } from '~/composables/community/useDmGroups'

const emit = defineEmits<{ open: [group: DmGroup] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const { groups, loading, createGroup } = useDmGroups()
const contacts = useCommunityContacts()

const createOpen = ref(false)
const title = ref('')
const selected = ref<Set<string>>(new Set())
const creating = ref(false)

const canCreate = computed(() => title.value.trim().length > 0 && selected.value.size > 0 && !creating.value)

function toggleMember(id: string) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

function contactName(person: { display_name: string | null, username: string | null }): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

async function onCreate() {
  if (!canCreate.value) return
  creating.value = true
  try {
    const { groupId, error } = await createGroup(title.value, [...selected.value])
    if (error || !groupId) {
      notify({ level: 'error', title: t(`community.groups.errors.${error ?? 'failed'}`) })
      return
    }
    createOpen.value = false
    title.value = ''
    selected.value = new Set()
    const created = groups.value.find((g) => g.id === groupId)
    if (created) emit('open', created)
  } finally {
    creating.value = false
  }
}

function preview(group: DmGroup): string {
  const body = (group.lastMessagePreview ?? '').replace(/\s+/g, ' ').trim()
  if (!body) return t('community.groups.noMessages')
  return group.lastMessageMine ? t('account.messages.youPrefix', { text: body }) : body
}

function relativeTime(value: string): string {
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('account.messages.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString(locale.value)
}
</script>

<template>
  <div class="shrink-0 border-b border-default">
    <div class="flex items-center gap-2 px-3 py-1.5">
      <UIcon name="i-lucide-users-round" class="size-3.5 shrink-0 text-dimmed" />
      <span class="min-w-0 flex-1 truncate text-xs font-semibold text-highlighted">
        {{ t('community.groups.title') }}
      </span>
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        size="3xs"
        square
        :aria-label="t('community.groups.create')"
        @click="createOpen = true"
      />
    </div>

    <ul v-if="groups.length" class="flex flex-col">
      <li v-for="group in groups" :key="group.id">
        <button
          type="button"
          class="flex w-full items-center gap-2.5 border-t border-default border-l-2 px-3 py-2 text-left transition hover:bg-elevated/60"
          :class="group.unread ? 'border-l-primary bg-primary/[0.04]' : 'border-l-transparent'"
          @click="emit('open', group)"
        >
          <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated">
            <UIcon name="i-lucide-users-round" class="size-4 text-muted" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span
                class="min-w-0 flex-1 truncate text-sm"
                :class="group.unread ? 'font-semibold text-highlighted' : 'font-medium text-default'"
              >{{ group.title }}</span>
              <span class="shrink-0 font-mono text-[10px] tabular-nums text-dimmed">{{ relativeTime(group.lastMessageAt) }}</span>
            </div>
            <span
              class="block truncate text-xs"
              :class="group.unread ? 'text-muted' : 'text-dimmed'"
            >{{ preview(group) }}</span>
          </div>
          <span v-if="group.unread" class="size-1.5 shrink-0 rounded-full bg-primary" />
        </button>
      </li>
    </ul>
    <p v-else-if="!loading" class="px-3 pb-2 text-[11px] text-dimmed">
      {{ t('community.groups.empty') }}
    </p>

    <UiModal v-model:open="createOpen" :title="t('community.groups.create')">
      <template #body>
        <div class="flex flex-col gap-3">
          <UInput
            v-model="title"
            :placeholder="t('community.groups.titlePlaceholder')"
            size="sm"
            :maxlength="80"
          />
          <div>
            <p class="mb-1.5 text-xs font-medium text-muted">{{ t('community.groups.pickContacts') }}</p>
            <p v-if="!contacts.contacts.value.length" class="text-xs text-dimmed">
              {{ t('community.groups.noContacts') }}
            </p>
            <div v-else class="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              <button
                v-for="person in contacts.contacts.value"
                :key="person.id"
                type="button"
                class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition hover:bg-elevated"
                :class="selected.has(person.id) ? 'bg-primary/10' : ''"
                @click="toggleMember(person.id)"
              >
                <UAvatar :src="person.avatar_url ?? undefined" :alt="contactName(person)" size="2xs" />
                <span class="min-w-0 flex-1 truncate text-sm text-default">{{ contactName(person) }}</span>
                <UIcon
                  :name="selected.has(person.id) ? 'i-lucide-check-circle-2' : 'i-lucide-circle'"
                  class="size-4 shrink-0"
                  :class="selected.has(person.id) ? 'text-primary' : 'text-dimmed'"
                />
              </button>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <UButton
              :label="t('community.groups.cancel')"
              color="neutral"
              variant="ghost"
              size="sm"
              @click="createOpen = false"
            />
            <UButton
              :label="t('community.groups.createConfirm')"
              color="primary"
              size="sm"
              :disabled="!canCreate"
              :loading="creating"
              @click="onCreate"
            />
          </div>
        </div>
      </template>
    </UiModal>
  </div>
</template>
