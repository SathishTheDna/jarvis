import Link from 'next/link'
import { redirect } from 'next/navigation'

import { SignOutButton } from '@/components/sign-out-button'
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
      <header className="flex items-center justify-between border-b border-sidebar-border bg-sidebar px-6 py-3 text-sidebar-foreground">
        <nav className="flex items-center gap-5">
          <Link href="/chat" className="flex items-center gap-2 font-heading text-sm font-bold tracking-tight">
            <span className="size-2 rounded-[1px] bg-sidebar-primary" aria-hidden />
            JARVIS
          </Link>
          <Link
            href="/admin"
            className="brand-eyebrow text-sidebar-foreground/60 transition-colors hover:text-sidebar-foreground"
          >
            Dashboard
          </Link>
          <Link
            href="/admin/users"
            className="brand-eyebrow text-sidebar-foreground/60 transition-colors hover:text-sidebar-foreground"
          >
            Users
          </Link>
          <Link
            href="/admin/tools"
            className="brand-eyebrow text-sidebar-foreground/60 transition-colors hover:text-sidebar-foreground"
          >
            Tools
          </Link>
        </nav>
        <div className="flex items-center gap-3">
          <span className="text-xs text-sidebar-foreground/60">
            {displayName}
          </span>
          <SignOutButton action={signOut} />
        </div>
      </header>
      <main className="flex flex-1 flex-col p-6">{children}</main>
    </div>
  )
}
