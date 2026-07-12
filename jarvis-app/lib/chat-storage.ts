// Session-only chat history (§6.3): survives an accidental refresh, wiped when
// the tab closes. There is deliberately no server-side persistence. Centralized
// here so the chat UI and the sign-out control agree on the same key and the
// history can be wiped on sign-out (otherwise the next user in the same tab
// would inherit the previous user's conversation).
export const CHAT_STORAGE_KEY = 'jarvis.chat.messages'

/** Remove any persisted chat history. Safe to call when storage is unavailable. */
export function clearChatHistory(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(CHAT_STORAGE_KEY)
  } catch {
    // sessionStorage may be unavailable (private mode / quota); ignore.
  }
}
