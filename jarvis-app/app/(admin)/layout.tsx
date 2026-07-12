import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { requireAdmin } from '@/lib/auth/guards'
import { createClient } from '@/lib/supabase/server'

async function signOut() {
  'use server'
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect('/login')
}

/**
 * Admin-only shell. {@link requireAdmin} enforces `role='admin'` + `aal2`;
 * non-admins are redirected to `/chat` before any admin page renders.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { supabase, claims, userId } = await requireAdmin()
  const { data: profile } = await supabase.from('users').select('name').eq('id', userId).single()
  const displayName = profile?.name ?? (typeof claims.email === 'string' ? claims.email : null)

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-border px-6 py-3">
        <nav className="flex items-center gap-4 text-sm">
          <Link href="/chat" className="font-semibold">
            Jarvis
          </Link>
          <Link href="/admin" className="text-muted-foreground hover:text-foreground">
            Dashboard
          </Link>
          <Link href="/admin/users" className="text-muted-foreground hover:text-foreground">
            Users
          </Link>
          <Link href="/admin/tools" className="text-muted-foreground hover:text-foreground">
            Tools
          </Link>
        </nav>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            {displayName}
          </span>
          <form action={signOut}>
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </header>
      <main className="flex flex-1 flex-col p-6">{children}</main>
    </div>
  )
}
