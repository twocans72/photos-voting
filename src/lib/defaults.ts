import { getDb } from './db'
import { shareWithGuests, uploadConfigured } from './immich'

/**
 * Trägt Standardgruppen (`groups.is_default`) in jedes Album ein, mit dem Recht beizutragen.
 * Jedes Paar genau einmal (`album_defaults`): Wer die Gruppe danach in einem Album
 * abwählt, bekommt sie dort nicht wieder. Teilt Immich ein Album nicht mit «Gäste»,
 * sieht die Gruppe es trotzdem, und der nächste Abgleich versucht es nochmals.
 * Gibt die Anzahl Alben zurück, bei denen das Beitragen noch fehlt.
 */
export async function applyDefaultGroups(): Promise<number> {
  const db = getDb()
  const open = db
    .prepare(
      `SELECT a.id AS album, a.immich_id, g.id AS grp FROM albums a JOIN groups g ON g.is_default = 1 AND g.is_public = 0
       WHERE a.gone_at IS NULL AND NOT EXISTS (SELECT 1 FROM album_defaults d WHERE d.album_id = a.id AND d.group_id = g.id)`
    )
    .all() as { album: number; immich_id: string; grp: number }[]
  if (open.length === 0) return 0
  const see = db.prepare('INSERT OR IGNORE INTO album_groups (album_id, group_id) VALUES (?, ?)')
  db.transaction(() => open.forEach((o) => see.run(o.album, o.grp)))()
  const contribute = db.prepare('UPDATE album_groups SET can_contribute = 1 WHERE album_id = ? AND group_id = ?')
  const done = db.prepare('INSERT OR IGNORE INTO album_defaults (album_id, group_id) SELECT ?, id FROM groups WHERE id = ? AND is_default = 1')
  let missing = 0
  for (const o of open) {
    try {
      if (!uploadConfigured()) throw new Error('IMMICH_UPLOAD_API_KEY fehlt')
      await shareWithGuests(o.immich_id)
      db.transaction(() => {
        // Inzwischen abgewählt oder kein Standard mehr: nichts mehr ändern
        if (done.run(o.album, o.grp).changes) contribute.run(o.album, o.grp)
      })()
    } catch (err) {
      missing++
      console.error(`[gruppen] Album ${o.album}: Beitragen für Standardgruppe noch nicht möglich:`, err)
    }
  }
  return missing
}
