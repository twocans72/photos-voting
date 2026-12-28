import { getDb } from './db'
import { defaultPhotographer } from './settings'

/** Von wem ein Foto ist: der im Admin gesetzte Name, sonst der Standardname. Ohne Album für alle Bilder. */
export function creditsFor(albumId?: number): (assetId: string) => string {
  const rows = getDb()
    .prepare('SELECT c.asset_id, c.name FROM asset_credits c WHERE ? IS NULL OR EXISTS (SELECT 1 FROM album_assets aa WHERE aa.asset_id = c.asset_id AND aa.album_id = ?)')
    .all(albumId ?? null, albumId ?? null) as { asset_id: string; name: string }[]
  const names = new Map(rows.map((r) => [r.asset_id, r.name]))
  const fallback = defaultPhotographer()
  return (assetId) => names.get(assetId) || fallback
}
