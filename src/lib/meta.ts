import { getDb } from './db'
import { getAsset, ImmichApiError, ImmichAsset } from './immich'
import { getSetting } from './settings'

// Was die Suche über ein Bild weiss (Tabelle asset_meta). Immich liefert
// Stichworte nur in der Einzelabfrage, darum liest der Takt jedes Bild einmal
// und merkt es sich.

// Neue Stichworte oder Namen ändern in Immich das Änderungsdatum des Bildes
// nicht: Deshalb wird jedes Bild auch ohne Anzeichen einmal am Tag neu gelesen.
const MAX_AGE = 24 * 60 * 60 * 1000
const PARALLEL = 4

/** «Canon» + «Canon EOS R5» → «Canon EOS R5» */
export function cameraName(make?: string | null, model?: string | null): string | null {
  if (make && model && model.toLowerCase().startsWith(make.toLowerCase())) return model
  return [make, model].filter(Boolean).join(' ') || null
}

/** Merkt Bilder zum Neulesen vor, deren Änderungsdatum in Immich nicht mehr stimmt. */
export function markChanged(assets: ImmichAsset[]): void {
  const db = getDb()
  const mark = db.prepare('UPDATE asset_meta SET read_at = 0 WHERE asset_id = ? AND updated_at != ? AND read_at > 0')
  db.transaction(() => {
    for (const a of assets) if (a.updatedAt) mark.run(a.id, a.updatedAt)
  })()
}

function store(a: ImmichAsset): void {
  const db = getDb()
  const e = a.exifInfo || {}
  // Bei Beiträgen verspricht die Datenschutzseite, dass der Ort nie erscheint;
  // auch Stichworte aus fremden Dateien bleiben draussen.
  const foreign = a.ownerId === getSetting('guest_user_id') || !!db.prepare('SELECT 1 FROM contributions WHERE asset_id = ?').get(a.id)
  const unique = (list: string[]) => JSON.stringify(Array.from(new Set(list.map((s) => s.trim()).filter(Boolean))))
  // Zweige wie «Personen/Anna» sind Namen, keine Motive
  const tags = foreign ? [] : (a.tags || []).filter((t) => !/^(people|personen)\//i.test(t.value)).map((t) => t.name)
  const people = (a.people || []).filter((p) => !p.isHidden).map((p) => p.name || '')
  db.prepare(
    `INSERT OR REPLACE INTO asset_meta (asset_id, updated_at, read_at, name, date, day, w, h, camera, lens, focal, f, exp, iso, country, place, tags, people, owner)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    a.id,
    a.updatedAt || '',
    Date.now(),
    a.originalFileName,
    a.fileCreatedAt,
    (a.localDateTime || a.fileCreatedAt).slice(0, 10),
    a.width || e.exifImageWidth || 4,
    a.height || e.exifImageHeight || 3,
    cameraName(e.make, e.model),
    e.lensModel || null,
    e.focalLength || null,
    e.fNumber || null,
    e.exposureTime || null,
    e.iso || null,
    foreign ? null : e.country || null,
    foreign ? null : e.city || null,
    unique(tags),
    unique(people),
    // Beiträge gehören in Immich alle demselben Benutzer, der sagt nichts über die Person
    foreign ? null : a.owner?.name?.trim() || null
  )
}

/** Liest fehlende, geänderte und alte Einträge neu und räumt verwaiste weg. */
export async function refreshMeta(): Promise<number> {
  const db = getDb()
  db.prepare('DELETE FROM asset_meta WHERE asset_id NOT IN (SELECT asset_id FROM album_assets)').run()
  const queue = (
    db
      .prepare(
        `SELECT aa.asset_id AS id FROM album_assets aa JOIN albums a ON a.id = aa.album_id LEFT JOIN asset_meta m ON m.asset_id = aa.asset_id
         WHERE a.gone_at IS NULL AND COALESCE(m.read_at, 0) < ?
         GROUP BY aa.asset_id ORDER BY MAX(a.is_visible)`
      )
      .all(Date.now() - MAX_AGE) as { id: string }[]
  ).map((r) => r.id)
  let read = 0
  // Gelesen wird von hinten, also zuerst, was Besucher sehen
  const work = async () => {
    for (let id = queue.pop(); id; id = queue.pop()) {
      try {
        store(await getAsset(id))
        read++
      } catch (err) {
        // 400/404: Das Bild ist gerade verschwunden, der nächste Abgleich räumt es weg
        if (err instanceof ImmichApiError && (err.status === 400 || err.status === 404)) continue
        queue.length = 0
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, work))
  return read
}
