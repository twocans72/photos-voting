export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { syncAlbumAssets } from '@/lib/sync'

/** Alle Bilder des Albums mit ihren Ausnahmen (`groups`: null = wie Album; `extra`: zusätzlich zum Album) und gesetzten Namen. */
export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = getDb()
  const album = db.prepare('SELECT id, immich_id FROM albums WHERE id = ?').get(params.id) as { id: number; immich_id: string } | undefined
  if (!album) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  let stale = false
  try {
    await syncAlbumAssets(album.id, album.immich_id)
  } catch (err) {
    // Immich nicht erreichbar: mit dem letzten bekannten Stand weiterarbeiten
    console.error('[admin] Bilder konnten nicht gelesen werden:', err)
    stale = true
  }
  const rows = db
    .prepare(
      `SELECT aa.asset_id AS id, c.name AS credit, acc.asset_id IS NOT NULL AS custom, COALESCE(acc.extra, 0) AS extra, con.asset_id IS NOT NULL AS contributed,
        (SELECT GROUP_CONCAT(ag.group_id) FROM asset_groups ag WHERE ag.asset_id = aa.asset_id) AS group_ids
       FROM album_assets aa LEFT JOIN asset_credits c ON c.asset_id = aa.asset_id LEFT JOIN asset_access acc ON acc.asset_id = aa.asset_id
         LEFT JOIN contributions con ON con.asset_id = aa.asset_id
       WHERE aa.album_id = ? ORDER BY aa.rowid`
    )
    .all(album.id) as { id: string; credit: string | null; custom: number; extra: number; contributed: number; group_ids: string | null }[]
  return NextResponse.json({
    stale,
    photos: rows.map((r) => {
      const groups = (r.group_ids || '').split(',').filter(Boolean).map(Number)
      // «Zusätzlich» ohne Gruppe (sie wurde gelöscht) ist dasselbe wie das Album
      const custom = r.extra ? groups.length > 0 : !!r.custom
      return { id: r.id, credit: r.credit, contributed: !!r.contributed, groups: custom ? groups : null, extra: custom && !!r.extra }
    }),
  })
}
