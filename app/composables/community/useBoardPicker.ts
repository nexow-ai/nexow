// "Save to board": any feed surface can request pinning a post to one of the
// viewer's moodboards; CommunityBoardPickerModal (mounted once per surface)
// watches the request and runs the pick/create flow. Auth-gated here so the
// card menus stay dumb.

export function useBoardPicker() {
  const auth = useAuth()
  const { openAuth } = useAuthModal()

  const boardPickerRequest = useState<{ postId: string, nonce: number } | null>(
    'nexow-board-picker-request',
    () => null
  )

  function requestSaveToBoard(postId: string) {
    if (!auth.userId.value) {
      // Claims can lag the live session by a beat — only prompt when truly signed out.
      if (!auth.isAuthenticated.value) openAuth('email')
      return
    }
    boardPickerRequest.value = { postId, nonce: Date.now() }
  }

  function clearBoardPickerRequest() {
    boardPickerRequest.value = null
  }

  return { boardPickerRequest, requestSaveToBoard, clearBoardPickerRequest }
}
