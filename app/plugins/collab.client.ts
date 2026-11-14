// Live screen collaboration, tied to the auth lifecycle.
//
// Everything about a session is server-held (that is what lets a guest's screen
// leave no trace in their own account), so every boot has to ask what is live and
// re-attach:
//
//   OWNED sessions   the screen already exists in this account's tree, carrying
//                    only a pointer node. Joining tags it and starts the two
//                    feeds, which is what fills the geometry back in.
//   JOINED sessions  the screen exists nowhere locally. It is minted into the
//                    synthetic "Shared" workspace.
//
// Sign-out tears everything down: a live socket and a projection cache belonging
// to the previous account must not survive into the next one.

import { startCollabMirror, stopCollabMirror } from '~/sync/collabMirror'
import { isCloudMode } from '~/sync/mode'

export default defineNuxtPlugin(() => {
  // Claims hold the id under `sub`, not `id` — go through useAuth so a truthy but
  // unhydrated user never queries with `user_id=eq.undefined`.
  const { userId } = useAuth()

  let attachedFor: string | null = null

  async function attach(uid: string): Promise<void> {
    // Privacy mode is a hard no in both directions: a local-only account must not
    // leave its widget code sitting in cloud projection rows.
    if (!isCloudMode()) return
    if (attachedFor === uid) return
    attachedFor = uid

    const collab = useScreenCollab()
    const screens = useCollabScreens()
    const shared = useCollabWorkspace()
    const { workspaces } = useDashboards()

    // The owner mirrors the projection into their own docs for as long as they
    // are signed in — see collabMirror for why it cannot loop.
    startCollabMirror()

    await collab.refresh(true)

    // Owned first: their screens already exist, so re-binding them is what stops
    // the owner briefly seeing their own live screen as empty.
    for (const session of collab.liveOwned.value) {
      if (!session.dashboardId) continue
      const target = workspaces.value
        .flatMap((w) => w.dashboards)
        .find((d) => d.id === session.dashboardId)
      if (!target) continue
      await screens.join(session.id, (node, fromRow) => {
        // The projection carries the geometry; the LOCAL id and name stay ours.
        // A session with no row yet has no geometry to give: its placeholder's
        // `widgets: []` would empty this screen, so only the tags are taken.
        Object.assign(target, fromRow ? node : {}, {
          id: target.id,
          name: target.name || node.name,
          collabId: session.id,
          collabOwned: true
        })
      })
    }

    await shared.restore()
  }

  function detach(): void {
    attachedFor = null
    stopCollabMirror()
    void useCollabScreens().leaveAll()
    useScreenCollab().reset()
  }

  watch(
    userId,
    (id) => {
      // Collaboration is additive: if any of it fails to attach, the app must
      // still boot with the user's own screens intact. A rejected promise here
      // would surface as an unhandled rejection in whatever happened to be
      // running, which is exactly the wrong blast radius for an optional feature.
      if (id) {
        attach(id).catch((err) => {
          console.warn('[nexow] live collaboration unavailable this session', err)
        })
      } else {
        try {
          detach()
        } catch (err) {
          console.warn('[nexow] collab teardown', err)
        }
      }
    },
    { immediate: true }
  )
})
