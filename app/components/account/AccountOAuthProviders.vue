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
  <div class="flex gap-2">
    <button
      v-for="p in providers"
      :key="p.id"
      type="button"
      class="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg border border-default bg-default px-2 py-2.5 text-sm text-highlighted transition hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-60"
      :disabled="loading"
      :aria-label="$t(`account.auth.providers.${p.id}`)"
      @click="emit('select', p.id)"
    >
      <span
        v-if="lastUsed === p.id"
        class="pointer-events-none absolute -top-2.5 left-2 z-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium leading-none text-primary"
      >
        {{ $t('account.auth.lastUsed') }}
      </span>

      <span class="inline-flex h-4 min-w-0 items-center justify-center gap-1.5">
        <span class="inline-flex size-4 shrink-0 items-center justify-center [&_svg]:block [&_svg]:size-4">
          <AccountGoogleIcon v-if="p.icon === 'google'" />
          <UIcon v-else :name="p.icon" class="size-4" />
        </span>
        <span class="inline-flex h-4 items-center truncate text-sm leading-none">{{ $t(`account.auth.providers.${p.id}`) }}</span>
      </span>

      <span class="flex items-center gap-0.5">
        <UKbd value="meta" size="sm" />
        <UKbd :value="p.shortcutKey" size="sm" />
      </span>

      <UIcon
        v-if="loading && loadingProvider === p.id"
        name="i-lucide-loader-circle"
        class="absolute size-4 animate-spin text-dimmed"
      />
    </button>
  </div>
</template>
