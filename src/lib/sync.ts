import { getDb } from './db'
import { applyDefaultGroups } from './defaults'
import { extendLotteries } from './lottery'
import { guardGuestAssets } from './contributions'
import { markChanged, refreshMeta } from './meta'
import { getAlbums, getAlbumAssets, ImmichAsset } from './immich'
import { digestMail, DigestItem, mailConfigured, sendMail } from './mail'
import { assetSql, countSql, coverSql, Viewer, viewerFor } from './access'
import { getSetting, setSetting } from './settings'
import { noteVideos, prepareVideos } from './videos'
import { handOver } from './videoUploads'

const MIN = 60 * 1000
const QUIET_PERIOD = 60 * MIN // so lange muss Ruhe sein, bevor Neues verschickt wird
const MIN_GAP = 20 * 60 * MIN // höchstens eine Sammelmail pro Tag

/**
 * Albumliste aus Immich übernehmen. Neue Alben sind unsichtbar, aber bewertbar.
 * Alben, die in Immich fehlen, werden gelöscht, wenn niemand sie bewertet oder
 * gemerkt hat; sonst bleiben sie mit gone_at markiert und öffentlich unsichtbar.
 */
export async function syncAlbums(): Promise<number> {
  const albums = await getAlbums()
  const db = getDb()
  const upsert = db.prepare(`
    INSERT INTO albums (immich_id, title, description, asset_count, cover_asset_id, voting_enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
    ON CONFLICT(immich_id) DO UPDATE SET
      title=excluded.title,
      description=excluded.description,
      asset_count=excluded.asset_count,
      cover_asset_id=excluded.cover_asset_id,
      gone_at=NULL,
      updated_at=CURRENT_TIMESTAMP
  `)
  const present = new Set(albums.map((a) => a.id))
  const known = db.prepare('SELECT id, immich_id FROM albums').all() as { id: number; immich_id: string }[]
  const tx = db.transaction(() => {
    for (const a of albums) upsert.run(a.id, a.albumName, a.description || null, a.assetCount, a.albumThumbnailAssetId || null)
    // Leere Antwort heisst eher «Immich hakt» als «alles gelöscht»
    if (albums.length === 0) return
    for (const k of known) {
      if (present.has(k.immich_id)) continue
      const used = db
        .prepare('SELECT EXISTS (SELECT 1 FROM ratings WHERE album_id = ?) OR EXISTS (SELECT 1 FROM favorites WHERE album_id = ?) AS used')
        .get(k.id, k.id) as { used: number }
      if (used.used) db.prepare('UPDATE albums SET gone_at = COALESCE(gone_at, ?) WHERE id = ?').run(Date.now(), k.id)
      else db.prepare('DELETE FROM albums WHERE id = ?').run(k.id)
    }
  })
  tx()
  await applyDefaultGroups()
  return albums.length
}

/**
 * Hält fest, welche Bilder ein Album enthält. Der erste Stand eines Albums ist
 * die Ausgangslage (first_seen = 0, gilt als gemeldet); alles, was später
 * dazukommt, ist «neu» und landet in der nächsten Sammelmail. Videos zeigt die
 * Website erst seit Ende 2026: Was ein Album da schon enthielt, gehört ebenfalls
 * zur Ausgangslage (albums.videos_seen).
 */
export function recordAssets(albumId: number, assets: ImmichAsset[]): number {
  guardGuestAssets(assets)
  markChanged(assets)
  noteVideos(assets)
  const assetIds = assets.map((a) => a.id)
  if (assetIds.length === 0) return 0
  const db = getDb()
  const have = new Set(
    (db.prepare('SELECT asset_id FROM album_assets WHERE album_id = ?').all(albumId) as { asset_id: string }[]).map((r) => r.asset_id)
  )
  const baseline = have.size === 0
  const old = !(db.prepare('SELECT videos_seen FROM albums WHERE id = ?').get(albumId) as { videos_seen: number } | undefined)?.videos_seen
  const videos = new Set(assets.filter((a) => a.type === 'VIDEO').map((a) => a.id))
  const now = Date.now()
  const insert = db.prepare('INSERT OR IGNORE INTO album_assets (album_id, asset_id, first_seen, notified) VALUES (?, ?, ?, ?)')
  const remove = db.prepare('DELETE FROM album_assets WHERE album_id = ? AND asset_id = ?')
  const wanted = new Set(assetIds)
  let added = 0
  const tx = db.transaction(() => {
    for (const id of assetIds) {
      if (!have.has(id)) {
        const known = baseline || (old && videos.has(id))
        insert.run(albumId, id, known ? 0 : now, known ? 1 : 0)
        if (!known) added++
      }
    }
    for (const id of Array.from(have)) if (!wanted.has(id)) remove.run(albumId, id)
    if (old) db.prepare('UPDATE albums SET videos_seen = 1 WHERE id = ?').run(albumId)
  })
  tx()
  return added
}

/** Was die Website zeigt: Fotos und Videos, keine reinen Tondateien. */
export const isShown = (a: ImmichAsset) => a.type === 'IMAGE' || a.type === 'VIDEO'

/** Bildliste eines Albums sofort nachführen. */
export async function syncAlbumAssets(albumId: number, immichId: string): Promise<void> {
  const assets = await getAlbumAssets(immichId, false)
  recordAssets(albumId, assets.filter(isShown))
}

/** Auch ausgeschaltete Alben: Der Admin sucht über alle, und ihre Bilder sieht sonst niemand. */
async function syncAllAssets(): Promise<void> {
  const db = getDb()
  const albums = db.prepare('SELECT id, immich_id FROM albums WHERE gone_at IS NULL').all() as { id: number; immich_id: string }[]
  for (const album of albums) {
    try {
      await syncAlbumAssets(album.id, album.immich_id)
    } catch (err) {
      console.error(`[sync] Album ${album.id}: Bilder konnten nicht gelesen werden:`, err)
    }
  }
}

/** Neues in einem Album, so wie es ein bestimmtes Konto sieht. */
function digestItems(viewer: Viewer): DigestItem[] {
  const db = getDb()
  const text = `COALESCE(NULLIF(a.title_de, ''), a.title) AS title, NULLIF(a.title_en, '') AS titleEn, ${coverSql(viewer, 'a')} AS coverAssetId`
  const albums = db
    .prepare(
      `SELECT a.id AS albumId, ${text}, ${countSql(viewer, 'a.id')} AS count, ${countSql(viewer, 'a.id', true)} AS videos
       FROM albums a WHERE a.is_visible = 1 AND a.gone_at IS NULL AND COALESCE(a.announced, 0) = 0 ORDER BY a.sort_order ASC`
    )
    .all() as Omit<DigestItem, 'isNewAlbum'>[]
  const photos = db
    .prepare(
      `SELECT a.id AS albumId, ${text}, COUNT(*) AS count, COUNT(v.asset_id) AS videos
       FROM album_assets aa JOIN albums a ON a.id = aa.album_id LEFT JOIN asset_video v ON v.asset_id = aa.asset_id
       WHERE aa.notified = 0 AND a.is_visible = 1 AND a.gone_at IS NULL AND COALESCE(a.announced, 0) = 1
         AND ${assetSql(viewer, 'aa.asset_id', 'aa.album_id')}
         AND NOT EXISTS (SELECT 1 FROM contributions con WHERE con.asset_id = aa.asset_id AND con.user_id = ?)
       GROUP BY a.id ORDER BY a.sort_order ASC`
    )
    .all(viewer.userId) as Omit<DigestItem, 'isNewAlbum'>[] // ohne die eigenen Beiträge
  return [...albums.filter((a) => a.count > 0).map((a) => ({ ...a, isNewAlbum: true })), ...photos.map((a) => ({ ...a, isNewAlbum: false }))]
}

/**
 * Verschickt die Sammelmail, wenn es Neues gibt, Ruhe eingekehrt ist und die
 * letzte Mail lange genug her ist. Jedes Konto bekommt nur, was es sehen darf;
 * wer nichts Neues sieht, bekommt keine Mail.
 */
async function maybeSendDigest(): Promise<string> {
  const db = getDb()
  const now = Date.now()
  // Ein Album, das noch keine Gruppe sieht, wartet mit der Ankündigung, bis es geteilt wird.
  const newAlbums = db
    .prepare(
      `SELECT a.id, a.visible_at AS latest FROM albums a
       WHERE a.is_visible = 1 AND a.gone_at IS NULL AND COALESCE(a.announced, 0) = 0
         AND (EXISTS (SELECT 1 FROM album_groups g WHERE g.album_id = a.id)
           OR EXISTS (SELECT 1 FROM asset_groups g JOIN album_assets aa ON aa.asset_id = g.asset_id WHERE aa.album_id = a.id))`
    )
    .all() as { id: number; latest: number | null }[]
  const newAssets = db
    .prepare(
      `SELECT a.id, MAX(aa.first_seen) AS latest
       FROM album_assets aa JOIN albums a ON a.id = aa.album_id
       WHERE aa.notified = 0 AND a.is_visible = 1 AND a.gone_at IS NULL AND COALESCE(a.announced, 0) = 1
       GROUP BY a.id`
    )
    .all() as { id: number; latest: number | null }[]
  const pending = [...newAlbums, ...newAssets]
  if (pending.length === 0) return 'nothing-new'

  const latest = Math.max(0, ...pending.map((a) => a.latest || 0))
  if (now - latest < QUIET_PERIOD) return 'waiting-for-quiet'
  const last = parseInt(getSetting('last_digest_at') || '0', 10)
  if (now - last < MIN_GAP) return 'waiting-for-gap'

  const recipients = (
    db.prepare('SELECT email, lang, unsub_token FROM users WHERE notify = 1').all() as { email: string; lang: 'de' | 'en'; unsub_token: string }[]
  )
    .map((r) => ({ ...r, items: digestItems(viewerFor(r.email)) }))
    .filter((r) => r.items.length > 0)

  // Vor dem Versand festhalten, was gemeldet wird: was währenddessen dazukommt, bleibt neu.
  const seen = db.prepare('SELECT album_id, asset_id FROM album_assets WHERE notified = 0').all() as { album_id: number; asset_id: string }[]
  let sent = 0
  if (recipients.length > 0) {
    if (!mailConfigured()) return 'smtp-not-configured'
    for (const r of recipients) {
      const mail = digestMail(r.lang === 'en' ? 'en' : 'de', r.items, r.unsub_token)
      if (await sendMail({ to: r.email, ...mail })) sent++
    }
    if (sent === 0) return 'all-sends-failed'
  }

  const ids = new Set(pending.map((a) => a.id))
  db.transaction(() => {
    for (const a of newAlbums) db.prepare('UPDATE albums SET announced = 1 WHERE id = ?').run(a.id)
    const done = db.prepare('UPDATE album_assets SET notified = 1 WHERE album_id = ? AND asset_id = ?')
    for (const s of seen) if (ids.has(s.album_id)) done.run(s.album_id, s.asset_id)
  })()
  if (sent > 0) setSetting('last_digest_at', String(now))
  return `sent-${sent}`
}

let running = false

/** Ein Durchlauf des Hintergrund-Jobs: Immich abgleichen, dann evtl. Sammelmail. */
export async function runTick(): Promise<{ albums: number; digest: string } | { skipped: true }> {
  if (running) return { skipped: true }
  running = true
  try {
    try {
      extendLotteries()
    } catch (err) {
      console.error('[lottery] Verlängern fehlgeschlagen:', err)
    }
    const albums = await syncAlbums()
    await syncAllAssets()
    try {
      await refreshMeta()
    } catch (err) {
      console.error('[suche] Bilddaten konnten nicht gelesen werden:', err)
    }
    const digest = await maybeSendDigest()
    void handOver().catch((err) => console.error('[video] Weitergabe an Immich fehlgeschlagen:', err))
    // Kann beim ersten Mal lange dauern, der Takt wartet nicht darauf
    void prepareVideos().catch((err) => console.error('[video] Vorbereiten fehlgeschlagen:', err))
    return { albums, digest }
  } finally {
    running = false
  }
}
