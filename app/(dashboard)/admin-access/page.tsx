import { redirect } from 'next/navigation'

// Admin Access is now the last section of the access page. Keeps old links working.
export default function Page() {
  redirect('/access-overview#admin-access')
}
