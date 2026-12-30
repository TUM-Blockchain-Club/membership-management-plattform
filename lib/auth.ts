import { safeAuthRedirect } from './authRedirect'
import { supabase } from './supabase'
import type { User, Session, AuthError } from '@supabase/supabase-js'
import { GMAIL_SETTINGS_SCOPE } from './email-signature/constants'

export interface AuthResponse {
  user: User | null;
  session: Session | null;
  error: AuthError | null;
}

export const auth = {
  signInWithGoogle: async () => {
    const callbackUrl = new URL('/auth/callback', window.location.origin)
    callbackUrl.searchParams.set('next', safeAuthRedirect(new URLSearchParams(window.location.search).get('next')))

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: callbackUrl.toString(),
      },
    })
    return { data, error }
  },

  authorizeGmailSignature: async () => {
    const callbackUrl = new URL('/auth/callback', window.location.origin)
    callbackUrl.searchParams.set('next', '/email-signature?gmail=authorized')

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: callbackUrl.toString(),
        scopes: GMAIL_SETTINGS_SCOPE,
        queryParams: {
          include_granted_scopes: 'true',
        },
      },
    })
    return { data, error }
  },

  signOut: async () => {
    const { error } = await supabase.auth.signOut()
    return { error }
  },

  getCurrentUser: async () => {
    const { data: { user }, error } = await supabase.auth.getUser()
    return { user, error }
  },

  getCurrentSession: async () => {
    const { data: { session }, error } = await supabase.auth.getSession()
    return { session, error }
  },

  onAuthStateChange: (callback: (event: string, session: Session | null) => void) => {
    return supabase.auth.onAuthStateChange(callback)
  },
}
