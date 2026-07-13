import Link from 'next/link'
import { redirect } from 'next/navigation'

import { SignOutButton } from '@/components/sign-out-button'
import { requireAal2 } from '@/lib/auth/guards'
import { createClient } from '@/lib/supabase/server'

async function signOut() {
  'use server'
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect('/login')
}

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { supabase, claims } = await requireAal2()

  // Admin link + display name are read from the user's own row (RLS allows the
  // own-row read at aal2). Fall back to the email when no name is set.
  const userId = typeof claims.sub === 'string' ? claims.sub : ''
  let isAdmin = false
  let name: string | null = null
  if (userId) {
    const { data } = await supabase.from('users').select('role, name').eq('id', userId).single()
    isAdmin = data?.role === 'admin'
    name = data?.name ?? null
  }
  const displayName = name ?? (typeof claims.email === 'string' ? claims.email : null)

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-sidebar-border bg-sidebar px-6 py-3 text-sidebar-foreground">
        <nav className="flex items-center gap-5">
          <Link href="/chat" className="flex items-center gap-2 font-heading text-sm font-bold tracking-tight">
            <span className="size-2 rounded-[1px] bg-sidebar-primary" aria-hidden />
            JARVIS
          </Link>
          {isAdmin && (
            <Link
              href="/admin"
              className="brand-eyebrow text-sidebar-foreground/60 transition-colors hover:text-sidebar-foreground"
            >
              Admin
            </Link>
          )}
        </nav>
        <div className="flex items-center gap-3">
          <span className="text-xs text-sidebar-foreground/60">
            {displayName}
          </span>
          <SignOutButton action={signOut} />
        </div>
      </header>
      <main className="flex flex-1 flex-col">{children}</main>
    </div>
  )
}
