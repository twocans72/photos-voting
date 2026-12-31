export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { applyDefaultGroups } from '@/lib/defaults'
import { randomToken } from '@/lib/users'

function editable(id: string): { id: number } | undefined {
  return getDb().prepare('SELECT id FROM groups WHERE id = ? AND is_public = 0').get(id) as { id: number } | undefined
}

/** Umbenennen (`name`), Herunterladen (`can_download`) oder Personensuche (`can_people`) erlauben, zum Standard in jedem Album machen (`is_default`) oder Einladungslink neu erzeugen/sperren (`invite`: 'new' | 'off'). */
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const group = editable(params.id)
  if (!group) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await request.json().catch(() => ({}))
  const db = getDb()
  if (body.name !== undefined) {
    const name = String(body.name).trim().slice(0, 60)
    if (!name) return NextResponse.json({ error: 'Name fehlt' }, { status: 400 })
    if (db.prepare('SELECT 1 FROM groups WHERE name = ? AND id != ?').get(name, group.id)) return NextResponse.json({ error: 'Diese Gruppe gibt es schon' }, { status: 409 })
    db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name, group.id)
  }
  if (typeof body.can_download === 'boolean') db.prepare('UPDATE groups SET can_download = ? WHERE id = ?').run(body.can_download ? 1 : 0, group.id)
  if (typeof body.can_people === 'boolean') db.prepare('UPDATE groups SET can_people = ? WHERE id = ?').run(body.can_people ? 1 : 0, group.id)
  if (body.invite === 'new' || body.invite === 'off') {
    db.prepare('UPDATE groups SET invite_token = ? WHERE id = ?').run(body.invite === 'new' ? randomToken(16) : null, group.id)
  }
  if (typeof body.is_default === 'boolean') {
    db.transaction(() => {
      db.prepare('UPDATE groups SET is_default = ? WHERE id = ?').run(body.is_default ? 1 : 0, group.id)
      // Aus heisst: neue Alben kommen ohne sie. Bisherige bleiben, wie sie sind.
      if (!body.is_default) db.prepare('DELETE FROM album_defaults WHERE group_id = ?').run(group.id)
    })()
    if (body.is_default) return NextResponse.json({ ok: true, missing: await applyDefaultGroups() })
  }
  return NextResponse.json({ ok: true })
}

/** Löscht die Gruppe. Bilder, die nur für sie frei waren, sieht danach nur noch der Admin. */
export async function DELETE(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const group = editable(params.id)
  if (!group) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  getDb().prepare('DELETE FROM groups WHERE id = ?').run(group.id)
  return NextResponse.json({ ok: true })
}
