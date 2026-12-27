export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { listGroups, members } from '@/lib/groups'
import { defaultPhotographer } from '@/lib/settings'

export async function GET() {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json({ groups: listGroups().map((g) => ({ ...g, members: members(g.id) })), photographer: defaultPhotographer() })
}

export async function POST(request: NextRequest) {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  const name = String(body.name || '').trim().slice(0, 60)
  if (!name) return NextResponse.json({ error: 'Name fehlt' }, { status: 400 })
  const db = getDb()
  if (db.prepare('SELECT 1 FROM groups WHERE name = ?').get(name)) return NextResponse.json({ error: 'Diese Gruppe gibt es schon' }, { status: 409 })
  const { lastInsertRowid } = db.prepare('INSERT INTO groups (name, created_at) VALUES (?, ?)').run(name, Date.now())
  return NextResponse.json({ id: Number(lastInsertRowid) })
}
