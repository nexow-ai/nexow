// Marketing deep link: `/?signup` opens the auth modal when signed out, then
// strips the marker so remaining panel deep links stay clean.
export default defineNuxtPlugin(() => {
  if (!import.meta.client) return

  const route = useRoute()
  const router = useRouter()
  if (route.path !== '/') return
  if (!('signup' in route.query)) return

  const { openAuth } = useAuthModal()
  const user = useSupabaseUser()
  const session = useSupabaseSession()

  const clean = () => {
    if (!('signup' in route.query)) return
    const query = { ...route.query }
    delete query.signup
    router.replace({ query }).catch(() => {})
  }

  // Defer one tick so session restore can populate before we decide.
  queueMicrotask(() => {
    if (!user.value && !session.value) openAuth('email')
    clean()
  })
})
