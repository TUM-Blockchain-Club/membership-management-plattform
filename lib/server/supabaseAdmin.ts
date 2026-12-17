import 'server-only'

import { createClient } from "@supabase/supabase-js"

let adminClient: ReturnType<typeof createClient> | null | undefined

export const getSupabaseAdminClient = () => {
  if (adminClient !== undefined) {
    return adminClient
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  // TODO: drop the legacy SUPABASE_SERVICE_KEY / SERVICE_ROLE_KEY aliases once every
  // deployment sets SUPABASE_SERVICE_ROLE_KEY (see supabase/README.md, "Environment Variables").
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SERVICE_ROLE_KEY

  if (!supabaseUrl || !serviceRoleKey) {
    adminClient = null
    return adminClient
  }

  adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })

  return adminClient
}
