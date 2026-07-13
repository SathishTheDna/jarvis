'use client'

import { Button } from '@/components/ui/button'
import { clearChatHistory } from '@/lib/chat-storage'

/**
 * Sign-out control. Sign-out itself is a server action (clears the auth cookies),
 * but the chat history lives in the browser's `sessionStorage` and would survive
 * into the next session in the same tab. Wiping it on click ensures the next user
 * who signs in never inherits the previous user's conversation.
 */
export function SignOutButton({ action }: { action: () => Promise<void> }) {
  return (
    <form action={action}>
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        onClick={() => clearChatHistory()}
        className="text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-sidebar-ring/50"
      >
        Sign out
      </Button>
    </form>
  )
}
