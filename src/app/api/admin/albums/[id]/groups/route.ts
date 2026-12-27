export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { listGroups, validGroupIds } from '@/lib/groups'

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const chosen = getDb().prepare('SELECT group_id FROM album_groups WHERE album_id = ?').all(params.id) as { group_id: number }[]
  return NextResponse.json({ groups: listGroups().map(({ id, name, is_public }) => ({ id, name, is_public })), chosen: chosen.map((c) => c.group_id) })
}

/** Setzt die Gruppen des Albums. Ohne Gruppe sieht es nur der Admin. */
export async function PUT(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = getDb()
  const album = db.prepare('SELECT id FROM albums WHERE id = ?').get(params.id) as { id: number } | undefined
  if (!album) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const ids = validGroupIds((await request.json().catch(() => ({}))).groupIds)
  if (!ids) return NextResponse.json({ error: 'Unbekannte Gruppe' }, { status: 400 })
  db.transaction(() => {
    const keep = new Set(ids)
    for (const { group_id } of db.prepare('SELECT group_id FROM album_groups WHERE album_id = ?').all(album.id) as { group_id: number }[]) {
      if (!keep.has(group_id)) db.prepare('DELETE FROM album_groups WHERE album_id = ? AND group_id = ?').run(album.id, group_id)
    }
    for (const id of ids) db.prepare('INSERT OR IGNORE INTO album_groups (album_id, group_id) VALUES (?, ?)').run(album.id, id)
    // Noch nicht angekündigt: Die Ruhezeit vor der Sammelmail beginnt neu, damit Zeit für Ausnahmen bleibt
    db.prepare('UPDATE albums SET visible_at = ? WHERE id = ? AND is_visible = 1 AND COALESCE(announced, 0) = 0').run(Date.now(), album.id)
  })()
  return NextResponse.json({ ok: true })
}
