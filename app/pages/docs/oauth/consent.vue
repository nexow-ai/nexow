<script setup lang="ts">
// The consent step of "Add Nexow to Claude" (and any other MCP client).
//
// Supabase Auth's OAuth 2.1 server runs the protocol — client registration, PKCE,
// codes, tokens. When a client sends someone to /auth/v1/oauth/authorize, Supabase
// sends the browser here with ?authorization_id=…, and this page only has to show
// who is asking and record the answer (approveAuthorization / denyAuthorization),
// after which Supabase redirects back to the client with a code or access_denied.
//
// The page is the Supabase project's "authorization path", on the Site URL host.
//
// It lives under /docs/ on purpose. Supabase sends the browser here with a query
// string, and Workbox matches navigations on path + query, so in any browser whose
// installed dashboard service worker predates this page, a path outside that
// worker's denylist (/oauth/consent was) is answered with the worker's CACHED
// shell — an older build that renders it as the /oauth/[venue] popup page
// ("Authorization received"), and the connection silently never completes.
// /docs/ has been denylisted (sent to the network) since July 2026, so every
// installed worker hands this page to the server and the current build.
// It must be signed in, and — for an account with 2FA — signed in WITH the second
// factor: the token the client receives carries this session's assurance level,
// and the database's second-factor policies (0101) would hide every row from an
// aal1 token.
import { notify } from '~/utils/notify'

definePageMeta({ layout: false })

interface ConsentDetails {
  authorization_id: string
  redirect_uri: string
  client: { id: string, name: string, uri: string, logo_uri: string }
  user: { id: string, email: string }
  scope: string
}

const { t } = useI18n({ useScope: 'global' })
useHead({ title: () => t('account.oauthConsent.pageTitle'), meta: [{ name: 'robots', content: 'noindex,nofollow' }] })

const route = useRoute()
const supabase = useSupabaseClient()
const user = useSupabaseUser()
const mfa = useMfa()
const { openAuth } = useAuthModal()

const authorizationId = computed(() => typeof route.query.authorization_id === 'string' ? route.query.authorization_id : '')
const details = shallowRef<ConsentDetails | null>(null)
const loading = ref(true)
const failed = ref(false)
const answering = ref<'allow' | 'deny' | null>(null)

const clientName = computed(() => details.value?.client.name?.trim() || 'An app')
const redirectHost = computed(() => {
  try {
    return details.value ? new URL(details.value.redirect_uri).host : ''
  } catch {
    return details.value?.redirect_uri ?? ''
  }
})
const signedIn = computed(() => !!user.value)
const owesSecondFactor = computed(() => signedIn.value && mfa.needsChallenge.value)

let request = 0
async function load() {
  const sequence = ++request
  failed.value = false
  details.value = null
  if (!authorizationId.value) {
    loading.value = false
    return
  }
  if (!signedIn.value || owesSecondFactor.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId.value)
    if (sequence !== request) return
    if (error || !data) {
      failed.value = true
      return
    }
    // Already consented earlier: Supabase hands back the redirect straight away.
    if (!('authorization_id' in data)) {
      window.location.replace(data.redirect_url)
      return
    }
    details.value = data as ConsentDetails
  } catch {
    if (sequence === request) failed.value = true
  } finally {
    if (sequence === request) loading.value = false
  }
}

async function answer(kind: 'allow' | 'deny') {
  if (!details.value || answering.value) return
  answering.value = kind
  try {
    const call = kind === 'allow' ? supabase.auth.oauth.approveAuthorization : supabase.auth.oauth.denyAuthorization
    const { data, error } = await call.call(supabase.auth.oauth, details.value.authorization_id, { skipBrowserRedirect: true })
    if (error || !data?.redirect_url) throw error ?? new Error('no redirect')
    window.location.replace(data.redirect_url)
  } catch {
    answering.value = null
    failed.value = true
    notify({ level: 'error', title: t('account.oauthConsent.failed') })
  }
}

async function switchAccount() {
  // This browser only. signOut()'s default scope is 'global', which would also sign the
  // account out of the Nexow mobile app and every other device just to pick another one here.
  await supabase.auth.signOut({ scope: 'local' })
  openAuth()
}

onMounted(() => {
  // Re-read whenever the session or its assurance level changes: signing in, or
  // clearing the 2FA code in the auth modal, is what unlocks the request.
  watch([signedIn, owesSecondFactor, authorizationId], () => { void load() }, { immediate: true })
})
</script>

<template>
  <main class="flex min-h-dvh items-center justify-center bg-default p-6 text-default">
    <div class="w-full max-w-md space-y-5">
      <p class="text-sm font-semibold text-muted">Nexow</p>

      <div v-if="loading" role="status" class="flex items-center gap-3 text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
        <span>{{ t('account.oauthConsent.loading') }}</span>
      </div>

      <section v-else-if="!authorizationId || failed" class="space-y-3">
        <UIcon name="i-lucide-circle-alert" class="size-8 text-error" />
        <p>{{ authorizationId ? t('account.oauthConsent.failed') : t('account.oauthConsent.missing') }}</p>
      </section>

      <section v-else-if="!signedIn" class="space-y-4">
        <UIcon name="i-lucide-lock-keyhole" class="size-8 text-muted" />
        <h1 class="text-xl font-semibold">{{ t('account.oauthConsent.signIn') }}</h1>
        <p class="text-muted">{{ t('account.oauthConsent.signInDetail') }}</p>
        <UButton block @click="openAuth()">{{ t('account.oauthConsent.signIn') }}</UButton>
      </section>

      <section v-else-if="owesSecondFactor" class="space-y-4">
        <UIcon name="i-lucide-shield-check" class="size-8 text-muted" />
        <h1 class="text-xl font-semibold">{{ t('account.oauthConsent.secondFactor') }}</h1>
        <p class="text-muted">{{ t('account.oauthConsent.secondFactorDetail') }}</p>
        <UButton block @click="openAuth()">{{ t('account.oauthConsent.secondFactor') }}</UButton>
      </section>

      <section v-else-if="details" class="space-y-5">
        <div class="flex items-center gap-3">
          <img v-if="details.client.logo_uri" :src="details.client.logo_uri" alt="" class="size-12 rounded-xl object-cover">
          <UIcon v-else name="i-lucide-plug" class="size-10 text-muted" />
          <h1 class="text-xl font-semibold break-words">{{ t('account.oauthConsent.title', { name: clientName }) }}</h1>
        </div>
        <p class="text-sm text-muted">{{ t('account.oauthConsent.signedInAs', { email: details.user.email }) }}</p>

        <div class="space-y-2 rounded-xl border border-default bg-elevated p-4">
          <p class="text-sm font-medium">{{ t('account.oauthConsent.willAllow', { name: clientName }) }}</p>
          <ul class="space-y-1.5 text-sm">
            <li class="flex gap-2"><UIcon name="i-lucide-eye" class="mt-0.5 size-4 shrink-0 text-muted" />{{ t('account.oauthConsent.canRead') }}</li>
            <li class="flex gap-2"><UIcon name="i-lucide-pencil" class="mt-0.5 size-4 shrink-0 text-muted" />{{ t('account.oauthConsent.canWrite') }}</li>
            <li class="flex gap-2"><UIcon name="i-lucide-coins" class="mt-0.5 size-4 shrink-0 text-muted" />{{ t('account.oauthConsent.canSpend') }}</li>
            <li class="flex gap-2"><UIcon name="i-lucide-megaphone" class="mt-0.5 size-4 shrink-0 text-muted" />{{ t('account.oauthConsent.canPost') }}</li>
          </ul>
          <p class="pt-1 text-xs text-dimmed">{{ t('account.oauthConsent.cannot') }}</p>
        </div>

        <p class="text-xs text-dimmed">{{ t('account.oauthConsent.redirect', { uri: redirectHost }) }} {{ t('account.oauthConsent.revoke') }}</p>

        <div class="flex gap-2">
          <UButton variant="soft" color="neutral" class="flex-1 justify-center" :loading="answering === 'deny'" :disabled="!!answering" @click="answer('deny')">
            {{ t('account.oauthConsent.deny') }}
          </UButton>
          <UButton class="flex-1 justify-center" :loading="answering === 'allow'" :disabled="!!answering" @click="answer('allow')">
            {{ t('account.oauthConsent.allow') }}
          </UButton>
        </div>
        <UButton variant="link" color="neutral" size="xs" :disabled="!!answering" @click="switchAccount">
          {{ t('account.oauthConsent.switchAccount') }}
        </UButton>
      </section>
    </div>
  </main>
</template>
