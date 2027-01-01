import { getDb } from './db'
import { defaultPhotographer } from './settings'

/**
 * Von wem ein Foto ist: der von Hand gesetzte Name (bei Beiträgen der des Kontos), sonst der
 * Benutzer, dem es in Immich gehört (dort «Geteilt von»), sonst der Standardname. Ohne Album für alle Bilder.
 */
export function creditsFor(albumId?: number): (assetId: string) => string {
  const rows = getDb()
    .prepare(
      `SELECT aa.asset_id, COALESCE(c.name, m.owner) AS name
       FROM album_assets aa LEFT JOIN asset_credits c ON c.asset_id = aa.asset_id LEFT JOIN asset_meta m ON m.asset_id = aa.asset_id
       WHERE (? IS NULL OR aa.album_id = ?) AND COALESCE(c.name, m.owner) IS NOT NULL`
    )
    .all(albumId ?? null, albumId ?? null) as { asset_id: string; name: string }[]
  const names = new Map(rows.map((r) => [r.asset_id, r.name]))
  const fallback = defaultPhotographer()
  return (assetId) => names.get(assetId) || fallback
}
