import { getDb } from './db'
import { addToAlbum, DiskFile, guestUserId, ImmichApiError, ImmichAsset, restoreAsset, shareWithGuests, trashAsset, uploadAsset, uploadConfigured } from './immich'
import { getSetting, setSetting } from './settings'
import { syncAlbumAssets } from './sync'
import type { User } from './users'
import { videoInfo } from './videos'

// Beiträge: Fotos, die Mitglieder über die Website hochladen. Wer sie sieht,
// steht immer ausdrücklich am Bild (asset_access), nie «wie Album».

export const MAX_BYTES = 50 * 1024 * 1024
export const MAX_PER_DAY = 500

export interface Contribution {
  id: string
  groups: number[]
  /** false = der Admin hat es auf «wie Album» gestellt */
  custom: boolean
  /** nur bei Videos: gibt es schon etwas zum Abspielen? */
  video?: { ready: boolean }
}

export interface Choice {
  id: number
  name: string
  is_public: number
  /** eigene Gruppe in diesem Album: sieht die Beiträge immer */
  own: number
}

export function cleanName(input: unknown): string {
  return typeof input === 'string' ? input.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80) : ''
}

/** Setzt den Namen am Foto. Bisherige Beiträge ziehen mit, ausser der Admin hat dort einen anderen gesetzt. */
export function rename(user: User, name: string): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, user.id)
    db.prepare('UPDATE asset_credits SET name = ? WHERE name = ? AND asset_id IN (SELECT asset_id FROM contributions WHERE user_id = ?)').run(name, user.name, user.id)
  })()
}

/** Gehört die Adresse zu einer Gruppe, die in diesem Album beitragen darf? */
export function mayContribute(email: string, albumId: number): boolean {
  return (
    uploadConfigured() &&
    !!getDb()
      .prepare(
        `SELECT 1 FROM album_groups ag JOIN groups g ON g.id = ag.group_id JOIN group_members m ON m.group_id = ag.group_id
         WHERE ag.album_id = ? AND ag.can_contribute = 1 AND g.is_public = 0 AND m.email = ? LIMIT 1`
      )
      .get(albumId, email)
  )
}

/**
 * Für wen die Person Bilder in diesem Album freigeben kann. Ihre eigenen Gruppen im Album
 * (`own`) sehen sie immer, die anderen Gruppen des Albums kann sie dazunehmen, und
 * «Öffentlich» auch dann, wenn das Album es nicht ist (Vorgabe Renzo, 31.12.2026).
 */
export function choices(email: string, albumId: number): Choice[] {
  return getDb()
    .prepare(
      `SELECT g.id, g.name, g.is_public, (g.is_public = 0
         AND EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.email = ?)) AS own
       FROM groups g WHERE g.is_public = 1 OR EXISTS (SELECT 1 FROM album_groups ag WHERE ag.album_id = ? AND ag.group_id = g.id)
       ORDER BY own DESC, g.is_public, g.name COLLATE NOCASE`
    )
    .all(email, albumId) as Choice[]
}

/** Gewählte Gruppen samt den eigenen, oder null, wenn etwas davon nicht zur Wahl steht. */
export function withOwn(wanted: unknown[], offered: Choice[], keep: number[] = []): number[] | null {
  const allowed = new Set([...keep, ...offered.map((c) => c.id)])
  if (!wanted.every((g): g is number => typeof g === 'number' && allowed.has(g))) return null
  return Array.from(new Set([...offered.filter((c) => c.own).map((c) => c.id), ...wanted]))
}

/** Eigene Beiträge, auf Wunsch nur die eines Albums. */
export function contributionsOf(userId: number, albumId?: number): Contribution[] {
  const rows = getDb()
    .prepare(
      `SELECT c.asset_id AS id, EXISTS (SELECT 1 FROM asset_access x WHERE x.asset_id = c.asset_id AND x.extra = 0) AS custom,
        (SELECT GROUP_CONCAT(g.group_id) FROM asset_groups g WHERE g.asset_id = c.asset_id) AS group_ids
       FROM contributions c WHERE c.user_id = ? AND (? IS NULL OR EXISTS (SELECT 1 FROM album_assets a WHERE a.asset_id = c.asset_id AND a.album_id = ?))
       ORDER BY c.created_at DESC, c.rowid DESC`
    )
    .all(userId, albumId ?? null, albumId ?? null) as { id: string; custom: number; group_ids: string | null }[]
  return rows.map((r) => ({ id: r.id, custom: !!r.custom, groups: (r.group_ids || '').split(',').filter(Boolean).map(Number) }))
}

/** Dasselbe für den Dialog, mit dem Stand der Videos. */
export function contributionsWithVideos(userId: number, albumId: number): Contribution[] {
  const videos = videoInfo()
  return contributionsOf(userId, albumId).map((c) => {
    const v = videos.get(c.id)
    return v ? { ...c, video: { ready: v.ready } } : c
  })
}

export function ownContributions(userId: number | null): Set<string> {
  return userId === null ? new Set() : new Set(contributionsOf(userId).map((c) => c.id))
}

/** Legt fest, wer ein Bild sieht; ohne Gruppe nur die Person selbst und der Admin. */
export function setVisibility(assetId: string, groups: number[]): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('DELETE FROM asset_access WHERE asset_id = ?').run(assetId) // nimmt asset_groups mit
    db.prepare('INSERT INTO asset_access (asset_id, updated_at) VALUES (?, ?)').run(assetId, Date.now())
    for (const g of groups) db.prepare('INSERT INTO asset_groups (asset_id, group_id) VALUES (?, ?)').run(assetId, g)
  })()
}

function forget(assetId: string): void {
  const db = getDb()
  db.transaction(() => {
    for (const table of ['album_assets', 'asset_access', 'asset_credits', 'ratings', 'favorites', 'contributions', 'asset_meta', 'asset_video']) {
      db.prepare(`DELETE FROM ${table} WHERE asset_id = ?`).run(assetId)
    }
  })()
}

/** Löscht einen Beitrag: in Immich in den Papierkorb, hier mit Stimmen und Favoriten. */
export async function removeContribution(assetId: string): Promise<void> {
  await trashAsset(assetId)
  forget(assetId)
}

/**
 * Bilder von «Gäste», die hier niemandem zugeordnet sind (z.B. nach dem
 * Zurückspielen einer alten Datenbank), würden die Gruppen des Albums erben.
 * Sie bleiben beim Admin, bis er etwas anderes festlegt.
 */
export function guardGuestAssets(assets: ImmichAsset[]): void {
  const guest = getSetting('guest_user_id')
  if (!guest) return
  const db = getDb()
  const hide = db.prepare(
    `INSERT OR IGNORE INTO asset_access (asset_id, updated_at) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM contributions WHERE asset_id = ?)`
  )
  for (const a of assets) if (a.ownerId === guest) hide.run(a.id, Date.now(), a.id)
}

/** Bildformat am Inhalt erkannt, nicht an Name oder Angabe des Browsers. */
export function detectType(b: Buffer): { mime: string; ext: string } | null {
  if (b.length < 12) return null
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return { mime: 'image/png', ext: 'png' }
  // «mif1» und «msf1» stehen auch bei AVIF; das nimmt Immich ebenfalls als HEIF an
  if (b.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|heim|heis|hevc|mif1)$/.test(b.toString('latin1', 8, 12))) return { mime: 'image/heic', ext: 'heic' }
  return null
}

export type UploadError = 'type' | 'taken' | 'immich'

/** Lädt ein Bild in ein Album. */
export async function contribute(user: User, album: { id: number; immich_id: string }, file: Buffer, filename: string, date: Date, groups: number[]): Promise<{ id: string } | { error: UploadError }> {
  const type = detectType(file)
  return type ? place(user, album, new Blob([new Uint8Array(file)], { type: type.mime }), type.ext, filename, date, groups) : { error: 'type' }
}

/**
 * Gibt eine geprüfte Datei an Immich weiter und legt sie ins Album. Rechte und Name stehen in der Datenbank, bevor das
 * Bild im Immich-Album liegt: Ein gleichzeitiger Abgleich zeigt es nie zu vielen.
 */
export async function place(
  user: User,
  album: { id: number; immich_id: string },
  file: Blob | DiskFile,
  ext: string,
  filename: string,
  date: Date,
  groups: number[],
  /** nur bei Videos: Dauer in Millisekunden */
  duration?: number
): Promise<{ id: string } | { error: UploadError }> {
  const db = getDb()
  const stem = filename.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} ._()-]/gu, '_').trim().slice(0, 100) || (duration === undefined ? 'Foto' : 'Video')
  let fresh: string | null = null
  try {
    setSetting('guest_user_id', await guestUserId())
    const up = await uploadAsset(file, `${stem}.${ext}`, date)
    const known = db.prepare('SELECT user_id FROM contributions WHERE asset_id = ?').get(up.id) as { user_id: number | null } | undefined
    if (known && known.user_id !== user.id) return { error: 'taken' }
    if (!known) {
      fresh = up.id
      // Früher gelöscht: Die Datei liegt noch im Papierkorb von «Gäste»
      if (up.duplicate) await restoreAsset(up.id)
      db.prepare('INSERT INTO contributions (asset_id, user_id, created_at) VALUES (?, ?, ?)').run(up.id, user.id, Date.now())
      db.prepare('INSERT INTO asset_credits (asset_id, name) VALUES (?, ?) ON CONFLICT(asset_id) DO UPDATE SET name = excluded.name').run(up.id, user.name)
    }
    setVisibility(up.id, groups)
    // Vor dem Album: Ein Video, das als Foto gälte, liesse sich samt Aufnahmeort herunterladen
    if (duration !== undefined) db.prepare('INSERT OR IGNORE INTO asset_video (asset_id, duration) VALUES (?, ?)').run(up.id, duration)
    await addToAlbum(album.immich_id, up.id).catch(async (err) => {
      if (!(err instanceof ImmichApiError) || err.status >= 500) throw err
      await shareWithGuests(album.immich_id)
      await addToAlbum(album.immich_id, up.id)
    })
    // Ohne ersten Stand des Albums gälten sonst alle bisherigen Bilder als neu
    if (!db.prepare('SELECT 1 FROM album_assets WHERE album_id = ? LIMIT 1').get(album.id)) await syncAlbumAssets(album.id, album.immich_id)
    db.prepare('INSERT OR IGNORE INTO album_assets (album_id, asset_id, first_seen, notified) VALUES (?, ?, ?, 0)').run(album.id, up.id, Date.now())
    return { id: up.id }
  } catch (err) {
    console.error('[beitrag] Hochladen fehlgeschlagen:', err)
    if (fresh) await removeContribution(fresh).catch((e) => console.error('[beitrag] Aufräumen fehlgeschlagen:', e))
    return { error: 'immich' }
  }
}
