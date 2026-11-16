/** Persistence implementations load only for a frame that needs them. The
 * trusted host still commits every accepted edit before acknowledging it. */
export const loadPrivateWidgetPersistence = () => import('./mobilePersistence/client')
export const loadSharedWidgetPersistence = () => import('./dataCollab/durableRuntime')
