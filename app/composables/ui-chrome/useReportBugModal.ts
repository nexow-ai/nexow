// Global "Report a bug" modal — opened from Settings and every context menu footer.
export function useReportBugModal() {
  const open = useState('nexow-report-bug-open', () => false)

  function show() {
    open.value = true
  }

  function close() {
    open.value = false
  }

  return { open, show, close }
}
