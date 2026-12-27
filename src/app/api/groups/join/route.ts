export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { addMember } from '@/lib/groups'
import { getUser } from '@/lib/users'

/** Tritt über den Einladungslink einer Gruppe bei. Ohne Anmeldung nur der Hinweis, dass der Link gilt. */
export async function POST(request: NextRequest) {
  const token = String((await request.json().catch(() => ({}))).token || '')
  const group = /^[a-f0-9]{32}$/.test(token) ? (getDb().prepare('SELECT id, name FROM groups WHERE invite_token = ? AND is_public = 0').get(token) as { id: number; name: string } | undefined) : undefined
  if (!group) return NextResponse.json({ error: 'invalid' }, { status: 404 })
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  addMember(group.id, user.email, 'link')
  return NextResponse.json({ ok: true, group: group.name })
}
