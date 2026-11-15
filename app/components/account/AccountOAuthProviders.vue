<script setup lang="ts">
import { oauthShortcutKey, type OAuthProviderId } from '~/composables/account/useLastOAuthProvider'

const props = withDefaults(defineProps<{
  enabled?: OAuthProviderId[]
  loading?: boolean
  loadingProvider?: OAuthProviderId | null
}>(), {
  loading: false,
  loadingProvider: null
})

const emit = defineEmits<{ select: [provider: OAuthProviderId] }>()

const { lastUsed } = useLastOAuthProvider()
const { t } = useI18n({ useScope: 'global' })
const badgeId = useId()

interface ProviderDef {
  id: OAuthProviderId
  icon: string
  shortcutKey: string
}

const ALL: ProviderDef[] = [
  { id: 'google', icon: 'google', shortcutKey: oauthShortcutKey('google') },
  { id: 'apple', icon: 'i-simple-icons-apple', shortcutKey: oauthShortcutKey('apple') },
  { id: 'github', icon: 'i-simple-icons-github', shortcutKey: oauthShortcutKey('github') }
]

const providers = computed(() => {
  const enabled = new Set(props.enabled?.length ? props.enabled : ALL.map(p => p.id))
  const list = ALL.filter(p => enabled.has(p.id))
  const last = lastUsed.value
  if (!last) return list
  return [...list].sort((a, b) => {
    if (a.id === last) return -1
    if (b.id === last) return 1
    return 0
  })
})
</script>

<template>
  <div class="oauth-providers">
    <button
      v-for="p in providers"
      :key="p.id"
      type="button"
      class="oauth-provider border border-default bg-default text-highlighted transition hover:bg-elevated focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
      :disabled="loading"
      :aria-label="t(`account.auth.providers.${p.id}`)"
      :aria-describedby="lastUsed === p.id ? `${badgeId}-${p.id}` : undefined"
      :aria-busy="loading && loadingProvider === p.id ? true : undefined"
      @click="emit('select', p.id)"
    >
      <span class="oauth-provider-label">
        <span class="inline-flex size-5 shrink-0 items-center justify-center [&_svg]:block [&_svg]:size-5">
          <UIcon v-if="loading && loadingProvider === p.id" name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
          <AccountGoogleIcon v-else-if="p.icon === 'google'" />
          <UIcon v-else :name="p.icon" class="size-5" />
        </span>
        <span>{{ t(`account.auth.providers.${p.id}`) }}</span>
      </span>

      <span v-if="lastUsed === p.id" :id="`${badgeId}-${p.id}`" class="oauth-last-used bg-primary/10 text-primary">
        {{ t('account.auth.lastUsed') }}
      </span>

      <span class="auth-keyboard-hint" aria-hidden="true">
        <UKbd value="meta" size="sm" />
        <UKbd :value="p.shortcutKey" size="sm" />
      </span>
    </button>
  </div>
</template>

<style scoped>
.oauth-providers {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.oauth-provider {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 12px;
  min-width: 0;
  min-height: 48px;
  padding: 12px 14px;
  border-radius: 12px;
  font-size: 0.9375rem;
  font-weight: 500;
}
.oauth-provider-label {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-shrink: 0;
}
.oauth-last-used {
  margin-left: auto;
  padding: 4px 8px;
  border-radius: 9999px;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.35;
  text-align: center;
  overflow-wrap: anywhere;
}
.auth-keyboard-hint {
  display: none;
  align-items: center;
  gap: 2px;
}
@media (min-width: 640px) {
  .oauth-providers { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .oauth-provider { flex-direction: column; justify-content: center; gap: 6px; padding: 12px 8px; font-size: 0.875rem; }
  .oauth-provider-label { gap: 6px; }
  .oauth-last-used { margin-left: 0; }
}
@media (min-width: 640px) and (hover: hover) and (pointer: fine) {
  .auth-keyboard-hint { display: flex; }
}
</style>
