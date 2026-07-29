// Open-state for the auth modal, shared so any surface (account panel sign-in
// button, the password-recovery deep link) can pop it at a specific step.
// Singleton module refs, same pattern as the other ui-chrome toggles.

import { ref } from 'vue'

export type AuthStep =
  | 'email' // ask for the email, then branch
  | 'password' // known email → sign in
  | 'signup' // new email → create account
  | 'claim-username' // signed in with no @handle yet (e.g. Google) → pick one
  | 'reset' // send a password-reset email
  | 'check-email' // post sign-up: confirm your email
  | 'set-password' // password-recovery deep link → choose a new password
  | 'google-only' // email exists but only via Google
  | 'mfa' // password accepted, account has 2FA → enter the 6-digit code
  | 'mfa-recovery' // authenticator lost → spend a recovery code to remove it

const _open = ref(false)
const _step = ref<AuthStep>('email')
const _presetEmail = ref('')
// Wall mode: the modal is the full-screen auth WALL (signed-out boot) — closing it
// would leave a dead page, so it is non-dismissible until a session exists.
const _wall = ref(false)

export function useAuthModal() {
  function openAuth(step: AuthStep = 'email', presetEmail = '') {
    _step.value = step
    _presetEmail.value = presetEmail
    _open.value = true
  }
  function closeAuth() {
    _open.value = false
  }
  function setWallMode(on: boolean) {
    _wall.value = on
  }
  return { open: _open, step: _step, presetEmail: _presetEmail, wallMode: _wall, openAuth, closeAuth, setWallMode }
}
