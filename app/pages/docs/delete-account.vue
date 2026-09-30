<script setup lang="ts">
// Public account-deletion page (/docs/delete-account) — reachable without the app
// or a session, which is what Google Play's "delete account URL" and the App
// Store's review require. It explains the process, what is deleted, what is kept
// (without identity) and the timeline, and hands off to the in-app flow:
// the button sets the delete intent and opens Settings → General, where the
// danger zone reopens its dialog once the person is signed in.
//
// After a deletion, signOutAfterDeletion lands here with ?deleted=1, and the page
// leads with the confirmation instead.

import { setDeleteAccountIntent } from '~/composables/account/useAccountDeletion'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const deleted = computed(() => route.query.deleted === '1')

function startDeletion() {
  setDeleteAccountIntent()
  // A full navigation: the app boots (and asks for sign-in if needed) on its own.
  window.location.assign('/?settings=general')
}

const sections = computed(() => [
  { icon: 'i-lucide-trash-2', title: t('account.deletion.page.whatTitle'), body: t('account.deletion.page.whatList') },
  { icon: 'i-lucide-credit-card', title: t('account.deletion.page.billingTitle'), body: t('account.deletion.page.billingBody') },
  { icon: 'i-lucide-eye-off', title: t('account.deletion.page.keptTitle'), body: t('account.deletion.page.keptBody') },
  { icon: 'i-lucide-clock', title: t('account.deletion.page.timingTitle'), body: t('account.deletion.page.timingBody') },
  { icon: 'i-lucide-mail', title: t('account.deletion.page.contactTitle'), body: t('account.deletion.page.contactBody') }
])

useHead(() => ({
  title: deleted.value ? t('account.deletion.page.deletedTitleShort') : t('account.deletion.page.title'),
  meta: [
    { name: 'description', content: t('account.deletion.page.metaDescription') },
    { property: 'og:title', content: `Nexow — ${t('account.deletion.page.title')}` },
    { property: 'og:description', content: t('account.deletion.page.metaDescription') }
  ]
}))
</script>

<template>
  <div class="h-dvh overflow-y-auto bg-default text-default">
    <header class="sticky top-0 z-10 border-b border-default bg-default/90 backdrop-blur">
      <div class="mx-auto flex h-12 max-w-4xl items-center gap-3 px-4">
        <NuxtLink
          to="/docs"
          class="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-highlighted"
        >
          <UIcon name="i-lucide-arrow-left" class="size-4" />
          Docs
        </NuxtLink>
        <span class="truncate text-sm font-semibold text-highlighted">{{ t('account.deletion.page.title') }}</span>
      </div>
    </header>

    <main class="mx-auto max-w-4xl px-4 py-8 sm:py-10">
      <section
        v-if="deleted"
        class="mb-8 rounded-3xl border border-success/40 bg-success/5 p-6 sm:p-8"
        role="status"
        data-testid="account-deleted"
      >
        <UIcon name="i-lucide-circle-check" class="mb-3 size-6 text-success" />
        <h1 class="text-2xl font-semibold tracking-tight text-highlighted">{{ t('account.deletion.page.deletedTitle') }}</h1>
        <p class="mt-2 text-sm leading-6 text-muted">{{ t('account.deletion.page.deletedBody') }}</p>
      </section>

      <section class="relative overflow-hidden rounded-3xl border border-default bg-elevated/50 p-6 shadow-sm sm:p-8">
        <div class="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-error/50 to-transparent" />
        <component :is="deleted ? 'h2' : 'h1'" class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">
          {{ t('account.deletion.page.title') }}
        </component>
        <p class="mt-4 max-w-2xl text-base leading-7 text-muted">{{ t('account.deletion.page.intro') }}</p>

        <h2 class="mt-6 text-sm font-semibold text-highlighted">{{ t('account.deletion.page.howTitle') }}</h2>
        <ol class="mt-2 flex list-decimal flex-col gap-1.5 pl-5 text-sm leading-6 text-muted">
          <li>{{ t('account.deletion.page.howWeb') }}</li>
          <li>{{ t('account.deletion.page.howApp') }}</li>
          <li>{{ t('account.deletion.page.howConfirm') }}</li>
        </ol>

        <UButton
          v-if="!deleted"
          :label="t('account.deletion.page.button')"
          icon="i-lucide-log-in"
          color="error"
          variant="soft"
          size="lg"
          class="mt-6"
          data-testid="start-account-deletion"
          @click="startDeletion"
        />
      </section>

      <section class="mt-8 grid gap-3 sm:grid-cols-2">
        <article
          v-for="item in sections"
          :key="item.title"
          class="rounded-2xl border border-default bg-default p-5"
        >
          <UIcon :name="item.icon" class="mb-3 size-5 text-primary" />
          <h2 class="text-sm font-semibold text-highlighted">{{ item.title }}</h2>
          <p class="mt-1 text-sm leading-6 text-muted">{{ item.body }}</p>
        </article>
      </section>

      <p class="mt-8 text-xs text-dimmed">
        <NuxtLink to="/docs/privacy" class="underline hover:text-highlighted">Privacy policy</NuxtLink>
      </p>
    </main>
  </div>
</template>
