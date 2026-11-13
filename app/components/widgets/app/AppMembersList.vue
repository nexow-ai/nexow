<script setup lang="ts">
// Who joined this app. Loaded on demand (it is the one list that can be long), and
// moderated by the OWNER only: a role select and ban / restore, both through the
// members route's `op` calls.
import type { AppMember } from '~/widgets/apps/api'

const props = defineProps<{
  members: AppMember[]
  count: number
  loading: boolean
  loaded: boolean
  isOwner: boolean
  busy: string | null
}>()

const emit = defineEmits<{
  load: []
  setRole: [userId: string, role: string]
  setStatus: [userId: string, status: string]
}>()

const { t } = useI18n({ useScope: 'global' })

const roleItems = computed(() => [
  { label: t('widget.app.members.roles.admin'), value: 'admin' },
  { label: t('widget.app.members.roles.member'), value: 'member' }
])

function roleColor(role: string): 'primary' | 'info' | 'neutral' {
  if (role === 'owner') return 'primary'
  if (role === 'admin') return 'info'
  return 'neutral'
}

function statusColor(status: string): 'success' | 'warning' | 'error' | 'neutral' {
  if (status === 'active') return 'success'
  if (status === 'pending') return 'warning'
  if (status === 'banned') return 'error'
  return 'neutral'
}

function roleLabel(role: string): string {
  if (role === 'owner' || role === 'admin' || role === 'member') return t(`widget.app.members.roles.${role}`)
  return role
}

function statusLabel(status: string): string {
  if (status === 'active' || status === 'pending' || status === 'banned') return t(`widget.app.members.statuses.${status}`)
  return status
}

const initials = (m: AppMember) => (m.username ?? m.name ?? '?').slice(0, 1).toUpperCase()
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div v-if="!loaded" class="flex items-center gap-2">
      <span class="text-[11px] text-muted">{{ t('widget.app.members.count', { n: count }) }}</span>
      <UButton
        class="ml-auto"
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-users"
        :label="t('widget.app.members.load')"
        :loading="loading"
        @click="emit('load')"
      />
    </div>
    <p v-if="loaded && !members.length" class="text-[11px] text-muted">{{ t('widget.app.members.empty') }}</p>
    <div
      v-for="m in members"
      :key="m.id"
      class="app-member flex items-center gap-2 rounded-md border border-default px-2 py-1"
      :data-member="m.id"
    >
      <UAvatar :src="m.avatarUrl ?? undefined" :text="initials(m)" size="2xs" />
      <span class="min-w-0 truncate text-xs text-highlighted">{{ m.username ? `@${m.username}` : m.name ?? m.id }}</span>
      <UBadge size="sm" variant="subtle" :color="roleColor(m.role)" :label="roleLabel(m.role)" />
      <UBadge size="sm" variant="soft" :color="statusColor(m.status)" :label="statusLabel(m.status)" />
      <div v-if="isOwner && m.role !== 'owner'" class="ml-auto flex items-center gap-1">
        <USelect
          :model-value="m.role"
          :items="roleItems"
          size="xs"
          class="w-24"
          :aria-label="t('widget.app.members.role')"
          :disabled="busy === `member:${m.id}`"
          @update:model-value="(role: string) => emit('setRole', m.id, role)"
        />
        <UButton
          size="xs"
          :color="m.status === 'banned' ? 'neutral' : 'error'"
          variant="ghost"
          :icon="m.status === 'banned' ? 'i-lucide-rotate-ccw' : 'i-lucide-ban'"
          :aria-label="m.status === 'banned' ? t('widget.app.members.restore') : t('widget.app.members.remove')"
          :loading="busy === `member:${m.id}`"
          @click="emit('setStatus', m.id, m.status === 'banned' ? 'active' : 'banned')"
        />
      </div>
    </div>
  </div>
</template>
