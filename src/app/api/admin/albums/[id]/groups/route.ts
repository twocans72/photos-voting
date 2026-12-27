export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { listGroups, validGroupIds } from '@/lib/groups'
import { shareWithGuests, uploadConfigured } from '@/lib/immich'

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const chosen = getDb().prepare('SELECT group_id, can_contribute FROM album_groups WHERE album_id = ?').all(params.id) as { group_id: number; can_contribute: number }[]
  return NextResponse.json({ groups: listGroups().map(({ id, name, is_public }) => ({ id, name, is_public })), chosen: chosen.map((c) => c.group_id), contribute: chosen.filter((c) => c.can_contribute).map((c) => c.group_id), uploadReady: uploadConfigured() })
}

/**
 * Setzt die Gruppen des Albums (`groupIds`) und welche davon beitragen dürfen
 * (`contributeIds`, fehlt = unverändert). Ohne Gruppe sieht es nur der Admin.
 */
export async function PUT(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = getDb()
  const album = db.prepare('SELECT id, immich_id FROM albums WHERE id = ?').get(params.id) as { id: number; immich_id: string } | undefined
  if (!album) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await request.json().catch(() => ({}))
  const ids = validGroupIds(body.groupIds)
  const contribute = body.contributeIds === undefined ? undefined : validGroupIds(body.contributeIds)
  if (!ids || contribute === null) return NextResponse.json({ error: 'Unbekannte Gruppe' }, { status: 400 })
  if (contribute?.length) {
    if (listGroups().some((g) => g.is_public && contribute.includes(g.id))) return NextResponse.json({ error: 'Beitragen können nur eigene Gruppen' }, { status: 400 })
    if (!uploadConfigured()) return NextResponse.json({ error: 'Das Hochladen ist noch nicht eingerichtet (IMMICH_UPLOAD_API_KEY fehlt)' }, { status: 409 })
    try {
      await shareWithGuests(album.immich_id)
    } catch (err) {
      console.error('[admin] Album konnte nicht mit «Gäste» geteilt werden:', err)
      return NextResponse.json({ error: 'Immich hat das Album nicht mit dem Benutzer «Gäste» geteilt. Bitte teile es in Immich von Hand mit ihm, als Bearbeiter.' }, { status: 502 })
    }
  }
  db.transaction(() => {
    const keep = new Set(ids)
    for (const { group_id } of db.prepare('SELECT group_id FROM album_groups WHERE album_id = ?').all(album.id) as { group_id: number }[]) {
      if (!keep.has(group_id)) db.prepare('DELETE FROM album_groups WHERE album_id = ? AND group_id = ?').run(album.id, group_id)
    }
    for (const id of ids) db.prepare('INSERT OR IGNORE INTO album_groups (album_id, group_id) VALUES (?, ?)').run(album.id, id)
    if (contribute) for (const id of ids) db.prepare('UPDATE album_groups SET can_contribute = ? WHERE album_id = ? AND group_id = ?').run(contribute.includes(id) ? 1 : 0, album.id, id)
    // Noch nicht angekündigt: Die Ruhezeit vor der Sammelmail beginnt neu, damit Zeit für Ausnahmen bleibt
    db.prepare('UPDATE albums SET visible_at = ? WHERE id = ? AND is_visible = 1 AND COALESCE(announced, 0) = 0').run(Date.now(), album.id)
  })()
  return NextResponse.json({ ok: true })
}
