// First-run welcome overlay. `seen` is persisted (so it fires once, and the flag
// rides along in the cloud snapshot once you sign in); `open` is transient. Kept
// tiny + separate from the modal component so Settings can re-open it later via
// show().
export function useWelcome() {
  const seen = usePersistedBooleanState('nexow-welcome-seen')
  const open = useState('nexow-welcome-open', () => false)

  function show() {
    open.value = true
  }
  // Close and remember — never auto-show again.
  function dismiss() {
    seen.value = true
    open.value = false
  }

  return { seen, open, show, dismiss }
}
