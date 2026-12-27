export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { addMember, parseEmails } from '@/lib/groups'

/** Trägt Adressen ein. Verschickt keine Mail; die Person meldet sich mit ihrer Adresse an. */
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const group = getDb().prepare('SELECT id FROM groups WHERE id = ? AND is_public = 0').get(params.id) as { id: number } | undefined
  if (!group) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await request.json().catch(() => ({}))
  const { emails, invalid } = parseEmails(String(body.emails || ''))
  const added = emails.filter((e) => addMember(group.id, e, 'admin')).length
  return NextResponse.json({ added, invalid })
}

export async function DELETE(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  getDb().prepare('DELETE FROM group_members WHERE group_id = ? AND email = ?').run(params.id, String(body.email || ''))
  return NextResponse.json({ ok: true })
}
