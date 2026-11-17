import { effectScope, watch } from 'vue'
import { storageMode } from '~/sync/mode'
import { uid } from '~/sync/session'

/** Identity for private data retained beyond a single asynchronous operation. */
export function widgetDataScopeKey(): string {
  return JSON.stringify([storageMode(), uid()])
}

/** Stop a multi-await operation from continuing against another account/backend.
 * Any transition invalidates it, including A → B → A before a read resolves. */
export function beginWidgetDataOperation() {
  const initial = widgetDataScopeKey()
  let changed = false
  // An archive often outlives the component it just closed. Its guard must stay
  // active until this operation settles, independently of that component scope.
  const observers = effectScope(true)
  observers.run(() => watch([() => uid(), () => storageMode()], () => { changed = true }, { flush: 'sync' }))
  return {
    assert() {
      if (changed || widgetDataScopeKey() !== initial) throw new Error('The widget account or storage mode changed. Try again in the current account.')
    },
    dispose: () => observers.stop()
  }
}

export type WidgetDataOperation = ReturnType<typeof beginWidgetDataOperation>
