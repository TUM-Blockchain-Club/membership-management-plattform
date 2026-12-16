import { NextResponse } from 'next/server'

function retired() {
  return NextResponse.json({ error: 'Manage permissions in the board-only Admin Access section of Access Management.', href: '/access-overview#admin-access' }, { status: 410 })
}
export const GET = retired
export const POST = retired
export const DELETE = retired
