import 'server-only'

import { createClient } from '@supabase/supabase-js'

import type { Database } from '@/supabase-types'

/**
 * Service-role Supabase client. **Server-only** — bypasses RLS, so it must never
 * be imported into client code. Use behind a verified `role='admin'` + `aal2`
 * guard for privileged writes (tool registry, access grants, role changes).
 */
export function createAdminClient() {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set')
  }

  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    serviceRoleKey,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    },
  )
}
