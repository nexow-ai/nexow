// Probe the sandbox host once, early, so widgets that mount after boot already know whether to
// load from their own origin or fall back to srcdoc (no srcdoc → src swap and double boot).
import { probeSandboxHost } from '~/widgets/sandbox/origin'

export default defineNuxtPlugin(() => {
  void probeSandboxHost()
})
