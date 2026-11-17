let switching = false
let held = 0
let movingStorage = false

export function privacyMoveInFlight(): boolean { return movingStorage }
export function setPrivacyMoveInFlight(value: boolean): void { movingStorage = value }

/** Storage moves and account teardown operate on the same legacy working set. */
export function accountTransitionInFlight(): boolean { return switching || held > 0 }
export function setAccountTransitionInFlight(value: boolean): void { switching = value }
export function holdAccountTransition(): () => void {
  held++
  let released = false
  return () => { if (!released) { released = true; held-- } }
}
