<script setup lang="ts">
// Compact own-profile hero for the You tab: identity at a glance, the jump to
// the public page, and the switch into the in-tab profile editor (the editable
// profile lives HERE now — Account → Profile became Reputation). Deliberately
// NOT the 700-line AccountPublicProfile — this is a header, not an editor.
const emit = defineEmits<{ edit: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

const profile = computed(() => auth.profile.value)
const name = computed(() => profile.value?.display_name || profile.value?.username || t('community.post.unnamed'))
</script>

<template>
  <div class="shrink-0 border-b border-default">
    <div
      class="h-16 bg-gradient-to-r from-primary/25 via-primary/10 to-elevated/60 bg-cover bg-center"
      :style="profile?.banner_url ? { backgroundImage: `url(${profile.banner_url})` } : {}"
    />
    <div class="flex items-start gap-3 px-3 pb-3">
      <UAvatar
        :src="profile?.avatar_url ?? undefined"
        :alt="name"
        size="lg"
        class="-mt-5 shrink-0 ring-2 ring-default"
      />
      <div class="min-w-0 flex-1 pt-1.5">
        <p class="truncate text-sm font-semibold text-highlighted">{{ name }}</p>
        <p v-if="profile?.username" class="truncate text-[11px] text-dimmed">{{ '@' + profile.username }}</p>
        <p v-if="profile?.description" class="mt-1 line-clamp-2 text-xs text-muted">{{ profile.description }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-1 pt-1.5">
        <UButton
          icon="i-lucide-pencil"
          size="xs"
          color="neutral"
          variant="soft"
          :label="t('community.you.editProfile')"
          @click="emit('edit')"
        />
        <UTooltip v-if="profile?.username" :text="t('community.you.viewPublic')">
          <UButton
            :to="`/${profile.username}`"
            target="_blank"
            icon="i-lucide-external-link"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            :aria-label="t('community.you.viewPublic')"
          />
        </UTooltip>
      </div>
    </div>
  </div>
</template>
