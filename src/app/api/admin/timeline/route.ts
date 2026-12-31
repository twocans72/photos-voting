export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { getDb } from '@/lib/db'
import { addOwnToAlbum, editConfigured, ImmichApiError, removeOwnFromAlbum, restoreOwn, timelineMonth, timelineMonths, trashOwn } from '@/lib/immich'
import { syncAlbumAssets } from '@/lib/sync'
import { videoInfo } from '@/lib/videos'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Timeline des Betreibers direkt aus Immich, auch Bilder ohne Album. Nur für den
 * Admin, und nicht, solange er die Website als Gruppe ansieht.
 * Ohne `month` alle Monate mit Anzahl, sonst die Bilder dieses Monats
 * (`albums`: in welchen Alben der Website es liegt, `dl`: ob es sich herunterladen lässt;
 * Videos nur aus Alben, von anderen hat die Website keine Fassung ohne Aufnahmeort).
 */
export async function GET(request: NextRequest) {
  if (!(await getViewer()).all) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const month = request.nextUrl.searchParams.get('month')
  if (month !== null && !/^\d{4}-\d{2}-01$/.test(month)) return NextResponse.json({ error: 'Unbekannter Monat' }, { status: 400 })
  try {
    const headers = { 'Cache-Control': 'private, no-store' }
    if (!month) return NextResponse.json(await timelineMonths(), { headers })
    const inside = getDb().prepare('SELECT a.id FROM album_assets aa JOIN albums a ON a.id = aa.album_id WHERE aa.asset_id = ? AND a.gone_at IS NULL ORDER BY a.id')
    const videos = videoInfo()
    return NextResponse.json((await timelineMonth(month)).map((p) => ({ ...p, dl: !p.video || !!videos.get(p.id)?.ready, albums: (inside.all(p.id) as { id: number }[]).map((a) => a.id) })), { headers })
  } catch (err) {
    console.error('[timeline] Immich antwortet nicht:', err)
    return NextResponse.json({ error: 'immich' }, { status: 502 })
  }
}

/**
 * Ausgewählte Bilder ändern. `action`:
 * `trash` = in den Papierkorb von Immich, `restore` = zurückholen, `album` = zum Album `albumId` hinzufügen,
 * `unalbum` = aus diesem Album nehmen (das Bild bleibt in Immich). Mit `undo` zählt Hinzugefügtes nicht als neu.
 */
export async function POST(request: NextRequest) {
  if (!(await getViewer()).all) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { ids, action, albumId, undo } = await request.json().catch(() => ({}))
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20000 || !ids.every((id) => typeof id === 'string' && UUID.test(id))) return NextResponse.json({ error: 'ids' }, { status: 400 })
  if (!['trash', 'restore', 'album', 'unalbum'].includes(action)) return NextResponse.json({ error: 'action' }, { status: 400 })
  if (!editConfigured()) return NextResponse.json({ error: 'no_key' }, { status: 409 })
  try {
    if (action === 'trash') await trashOwn(ids)
    else if (action === 'restore') await restoreOwn(ids)
    else {
      const album = getDb().prepare('SELECT id, immich_id FROM albums WHERE id = ? AND gone_at IS NULL').get(Number(albumId)) as { id: number; immich_id: string } | undefined
      if (!album) return NextResponse.json({ error: 'album' }, { status: 404 })
      // Beiträge gehören in ihr Album: herausgenommen lägen sie unsichtbar beim Benutzer «Gäste»
      const contributed = getDb().prepare('SELECT 1 FROM contributions WHERE asset_id = ?')
      const own = action === 'album' ? ids : ids.filter((id) => !contributed.get(id))
      const result = action === 'album' ? await addOwnToAlbum(album.immich_id, ids) : { removed: own.length ? await removeOwnFromAlbum(album.immich_id, own) : 0, kept: ids.length - own.length }
      // In Immich ist es geschehen; hakt nur das Nachführen, holt es der nächste Takt nach
      await syncAlbumAssets(album.id, album.immich_id).catch((err) => console.error('[timeline] Album nicht nachgeführt:', err))
      if (action === 'album' && undo === true) {
        const known = getDb().prepare('UPDATE album_assets SET notified = 1 WHERE album_id = ? AND asset_id = ?')
        getDb().transaction(() => ids.forEach((id) => known.run(album.id, id)))()
      }
      return NextResponse.json(result)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error(`[timeline] ${action} fehlgeschlagen:`, err)
    const refused = err instanceof ImmichApiError && (err.status === 401 || err.status === 403)
    return NextResponse.json({ error: refused ? 'key_rights' : 'immich' }, { status: 502 })
  }
}
