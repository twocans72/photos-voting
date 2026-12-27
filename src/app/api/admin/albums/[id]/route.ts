export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { isDate } from '@/lib/lottery'
import { syncAlbumAssets } from '@/lib/sync'

export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await request.json()
  const db = getDb()
  const fields: string[] = []
  const values: unknown[] = []
  // Öffentliche Texte; leer = nicht gesetzt
  for (const key of ['title_de', 'title_en', 'description_de', 'description_en'] as const) {
    if (body[key] === undefined) continue
    const value = typeof body[key] === 'string' ? body[key].trim() : ''
    fields.push(`${key} = ?`)
    values.push(value || null)
  }
  if (body.is_visible) {
    // Ohne deutschen Titel würde der interne Immich-Name (photos_…) öffentlich
    const current = db.prepare('SELECT title_de FROM albums WHERE id = ?').get(params.id) as { title_de: string | null } | undefined
    const titleDe = body.title_de !== undefined ? String(body.title_de || '').trim() : current?.title_de
    if (!titleDe) return NextResponse.json({ error: 'Zuerst einen deutschen Titel setzen' }, { status: 400 })
  }
  if (body.is_visible !== undefined) {
    fields.push('is_visible = ?')
    values.push(body.is_visible ? 1 : 0)
    // Zeitpunkt merken: neu sichtbare Alben werden erst nach einer Ruhezeit angekündigt.
    if (body.is_visible) {
      fields.push('visible_at = ?')
      values.push(Date.now())
    }
  }
  if (body.voting_enabled !== undefined) { fields.push('voting_enabled = ?'); values.push(body.voting_enabled ? 1 : 0) }
  if (body.lottery_enabled !== undefined) { fields.push('lottery_enabled = ?'); values.push(body.lottery_enabled ? 1 : 0) }
  if (body.lottery_end !== undefined) {
    if (body.lottery_end && !isDate(body.lottery_end)) return NextResponse.json({ error: 'Ungültiges Datum' }, { status: 400 })
    fields.push('lottery_end = ?')
    values.push(body.lottery_end || null)
  }
  if (fields.length === 0) return NextResponse.json({ error: 'No fields' }, { status: 400 })
  fields.push('updated_at = CURRENT_TIMESTAMP')
  values.push(params.id)
  db.prepare(`UPDATE albums SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  const album = db.prepare('SELECT * FROM albums WHERE id = ?').get(params.id) as { id: number; immich_id: string } | undefined
  if (body.is_visible && album) {
    // Ohne Bildliste wäre das Album leer: die Rechte prüfen gegen album_assets
    await syncAlbumAssets(album.id, album.immich_id).catch((err) => console.error('[admin] Bilder konnten nicht gelesen werden:', err))
  }
  return NextResponse.json(album)
}

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const album = getDb()
    .prepare(
      `SELECT a.*,
        (SELECT COUNT(*) FROM ratings r WHERE r.album_id = a.id) AS vote_count,
        (SELECT COUNT(DISTINCT r.user_id) FROM ratings r WHERE r.album_id = a.id AND r.user_id IS NOT NULL) AS lottery_count,
        (SELECT COUNT(DISTINCT COALESCE('u' || r.user_id, 'v' || r.visitor)) FROM ratings r WHERE r.album_id = a.id) AS voter_count
       FROM albums a WHERE a.id = ?`
    )
    .get(params.id)
  if (!album) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(album)
}
