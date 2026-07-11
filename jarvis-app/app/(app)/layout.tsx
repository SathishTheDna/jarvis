import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Button } from '@/components/ui/button'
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

  // Admin link is shown only to admins (own-row read under RLS at aal2).
  const userId = typeof claims.sub === 'string' ? claims.sub : ''
  let isAdmin = false
  if (userId) {
    const { data } = await supabase.from('users').select('role').eq('id', userId).single()
    isAdmin = data?.role === 'admin'
  }

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-border px-6 py-3">
        <nav className="flex items-center gap-4 text-sm">
          <Link href="/chat" className="font-semibold">
            Jarvis
          </Link>
          {isAdmin && (
            <Link href="/admin/users" className="text-muted-foreground hover:text-foreground">
              Admin
            </Link>
          )}
        </nav>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            {typeof claims.email === 'string' ? claims.email : null}
          </span>
          <form action={signOut}>
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </header>
      <main className="flex flex-1 flex-col">{children}</main>
    </div>
  )
}
