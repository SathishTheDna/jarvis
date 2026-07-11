import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

import type { Database } from '@/supabase-types'

/**
 * Per-request, cookie-bound server Supabase client (anon key). Reads/writes the
 * auth cookies so RSCs, Route Handlers, and Server Actions share one session.
 * Never use the returned client for privileged writes — use the admin client.
 */
export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            )
          } catch {
            // `setAll` was called from a Server Component. This can be ignored
            // because `proxy.ts` refreshes the session on every request.
          }
        },
      },
    },
  )
}
