export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { VIEW_AS_COOKIE } from '@/lib/access'
import { getAdminFromRequest } from '@/lib/auth'
import { validGroupIds } from '@/lib/groups'

/** «Ansehen als»: Der Admin sieht die Website wie ein Mitglied dieser Gruppe; null = wieder alles. */
export async function POST(request: NextRequest) {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { groupId } = await request.json().catch(() => ({}))
  if (groupId !== null && !validGroupIds([groupId])) return NextResponse.json({ error: 'Unbekannte Gruppe' }, { status: 400 })
  const response = NextResponse.json({ ok: true })
  response.cookies.set(VIEW_AS_COOKIE, groupId === null ? '' : String(groupId), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: groupId === null ? 0 : 24 * 60 * 60,
  })
  return response
}
