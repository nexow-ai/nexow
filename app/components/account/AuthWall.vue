<script setup lang="ts">
// The signed-out boot surface: Nexow is cloud-default, so the dashboard requires a
// session. This renders a quiet branded backdrop with the benefits pitch and holds
// the auth modal open in wall mode (non-dismissible — closing it would leave a dead
// page). The modal itself, and every auth step in it, is the ordinary AuthModal.
import { COOKIE_CONSENT_EVENT, hasCookieConsent } from '~/utils/cookieConsent'

const { t } = useI18n({ useScope: 'global' })
const { open, step, openAuth, closeAuth, setWallMode } = useAuthModal()
const user = useSupabaseUser()
const session = useSupabaseSession()

// The auth modal locks the page while open (body pointer-events:none +
// aria-hidden/focus-trap on everything outside it). On a first visit the boot
// splash is still up showing the cookie-consent dialog, and opening the modal
// under it dead-clicks the Accept button — the splash then never finishes.
// Hold the modal until consent exists; the splash dispatches the event on Accept.
const openWall = () => {
  setWallMode(true)
  openAuth('email')
}

onMounted(() => {
  if (hasCookieConsent()) {
    openWall()
  } else {
    window.addEventListener(COOKIE_CONSENT_EVENT, openWall, { once: true })
  }
})
onBeforeUnmount(() => {
  window.removeEventListener(COOKIE_CONSENT_EVENT, openWall)
  // Signed in → the gate swaps to the workspace; the modal returns to normal duty.
  setWallMode(false)
  // Drop a stale signed-out step so it can't float over the workspace. Post-sign-in
  // gates (claim-username, set-password) are opened by the auth plugin and must
  // survive the wall → workspace swap — and so must the second-factor prompt, which
  // is the one thing here that is still part of signing in.
  const SURVIVES: typeof step.value[] = ['claim-username', 'set-password', 'mfa', 'mfa-recovery']
  if (open.value && !SURVIVES.includes(step.value)) {
    closeAuth()
  }
})

// If something closes the modal anyway (a future step forgets the wall), reopen —
// a signed-out user must always have the auth surface in front of them. Only while
// actually signed out: a SUCCESSFUL wall sign-in also closes the modal (the wall
// stays mounted until hydration flips the boot state), and reopening then would
// greet the fresh session with a stale sign-in modal over the workspace. The
// session guard matters: useSupabaseUser (claims) populates asynchronously AFTER
// the session lands, so right after a wall sign-in `user` is still null — checking
// claims alone re-opened the login modal over a freshly signed-in workspace.
watch(open, (isOpen) => {
  if (!isOpen && !user.value && !session.value) openAuth('email')
})
</script>

<template>
  <div class="auth-wall fixed inset-0 flex items-center justify-center overflow-hidden">
    <div class="pointer-events-none absolute inset-0 opacity-60">
      <span class="wall-glow wall-glow--a" />
      <span class="wall-glow wall-glow--b" />
    </div>

    <!-- The benefits pitch, drifting in the margins around the modal (lg+). -->
    <AccountSignInBenefitsFloat />

    <!-- Brand header, pinned clear of both the modal and the floating cards
         (width-capped so the subtitle never runs under the edge cards). -->
    <header class="pointer-events-none absolute inset-x-0 top-0 mx-auto hidden max-w-xl px-6 pt-9 text-center lg:block">
      <h1 class="text-lg font-semibold tracking-tight text-highlighted">{{ t('account.wall.title') }}</h1>
      <p class="mt-1 text-sm text-muted">{{ t('account.wall.subtitle') }}</p>
    </header>

    <!-- The workspace (and AccountPanel's modal instance) is not mounted while the
         wall shows, so the wall carries its own. -->
    <AccountAuthModal />
  </div>
</template>

<style scoped>
.auth-wall {
  background: var(--ui-bg);
}
.wall-glow {
  position: absolute;
  border-radius: 9999px;
  filter: blur(96px);
}
.wall-glow--a {
  top: -10%;
  left: -5%;
  width: 40vw;
  height: 40vw;
  background: color-mix(in oklch, var(--ui-primary) 24%, transparent);
}
.wall-glow--b {
  bottom: -15%;
  right: -10%;
  width: 45vw;
  height: 45vw;
  background: color-mix(in oklch, #7c3aed 18%, transparent);
}
</style>
