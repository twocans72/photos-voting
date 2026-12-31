import { cookies } from 'next/headers'
import { createHmac, timingSafeEqual } from 'crypto'
import { getAdminFromRequest } from './auth'
import { getDb } from './db'
import { getUser } from './users'

// Die eine Stelle, die entscheidet, wer welches Bild sieht. Jede Abfrage, die
// Bilder, Zahlen oder Titelbilder an Besucher gibt, geht über assetSql().

/** `all` = sieht alles (Admin); sonst zählen die Gruppen und die eigenen Beiträge (`userId`). */
export interface Viewer {
  all: boolean
  groups: number[]
  userId: number | null
}

export interface Group {
  id: number
  name: string
  is_public: number
}

export const VIEW_AS_COOKIE = 'view_as'

export function publicGroupId(): number {
  const row = getDb().prepare('SELECT id FROM groups WHERE is_public = 1').get() as { id: number } | undefined
  if (!row) throw new Error('Gruppe «Öffentlich» fehlt, scripts/migrate.js ausführen')
  return row.id
}

/** Rechte einer Adresse: «Öffentlich», alle Gruppen, in denen sie steht, und die eigenen Beiträge. */
export function viewerFor(email: string | null): Viewer {
  const groups = [publicGroupId()]
  let userId: number | null = null
  if (email) {
    const rows = getDb().prepare('SELECT group_id FROM group_members WHERE email = ?').all(email) as { group_id: number }[]
    groups.push(...rows.map((r) => r.group_id))
    userId = (getDb().prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: number } | undefined)?.id ?? null
  }
  return { all: false, groups, userId }
}

/** Gruppe, als die der Admin die Website gerade ansieht, sonst null. */
export async function viewAs(): Promise<Group | null> {
  const id = Number((await cookies()).get(VIEW_AS_COOKIE)?.value)
  if (!Number.isInteger(id) || id <= 0) return null
  return (getDb().prepare('SELECT id, name, is_public FROM groups WHERE id = ?').get(id) as Group | undefined) || null
}

/** Wer die aktuelle Anfrage stellt. Der Admin sieht alles, ausser er schaut als Gruppe. */
export async function getViewer(): Promise<Viewer> {
  if (await getAdminFromRequest()) {
    const as = await viewAs()
    return as ? { all: false, groups: [publicGroupId(), as.id], userId: null } : { all: true, groups: [], userId: null }
  }
  return viewerFor((await getUser())?.email || null)
}

function idList(viewer: Viewer): string {
  return viewer.groups.filter((n) => Number.isInteger(n)).join(',') || '-1'
}

/**
 * SQL-Bedingung «dieser Betrachter sieht das Bild». `asset` und `album` sind
 * Spaltennamen der umgebenden Abfrage (nie Eingaben von aussen).
 */
export function assetSql(viewer: Viewer, asset: string, album: string): string {
  if (viewer.all) return '1'
  const ids = idList(viewer)
  const own = Number.isInteger(viewer.userId) ? `EXISTS (SELECT 1 FROM contributions con WHERE con.asset_id = ${asset} AND con.user_id = ${viewer.userId}) OR ` : ''
  return `(${own}EXISTS (SELECT 1 FROM asset_groups asg WHERE asg.asset_id = ${asset} AND asg.group_id IN (${ids}))
    OR (NOT EXISTS (SELECT 1 FROM asset_access acc WHERE acc.asset_id = ${asset} AND acc.extra = 0)
      AND EXISTS (SELECT 1 FROM album_groups alg WHERE alg.album_id = ${album} AND alg.group_id IN (${ids})
        AND NOT EXISTS (SELECT 1 FROM asset_hidden ah WHERE ah.asset_id = ${asset} AND ah.group_id = alg.group_id))))`
}

/** SQL-Bedingung «Album `a` ist offen»: eingeschaltet und in Immich vorhanden. Der Admin sieht auch die ausgeschalteten. */
export function openSql(viewer: Viewer): string {
  return viewer.all ? 'a.gone_at IS NULL' : 'a.is_visible = 1 AND a.gone_at IS NULL'
}

/** SQL-Bedingung «dieser Betrachter sieht das Album»: über seine Gruppen oder weil darin ein Bild für ihn frei ist. */
export function albumSql(viewer: Viewer, album: string): string {
  if (viewer.all) return '1'
  return `(EXISTS (SELECT 1 FROM album_groups alg WHERE alg.album_id = ${album} AND alg.group_id IN (${idList(viewer)}))
    OR EXISTS (SELECT 1 FROM album_assets va WHERE va.album_id = ${album} AND ${assetSql(viewer, 'va.asset_id', 'va.album_id')}))`
}

/** Titelbild für diesen Betrachter: das aus Immich, sonst das Ersatzbild, sonst sein bestbewertetes erlaubtes Bild. */
export function coverSql(viewer: Viewer, albumAlias: string): string {
  const allowed = `SELECT ca.asset_id FROM album_assets ca WHERE ca.album_id = ${albumAlias}.id AND ${assetSql(viewer, 'ca.asset_id', 'ca.album_id')}`
  return `COALESCE((${allowed} AND ca.asset_id = ${albumAlias}.cover_asset_id),
    (${allowed} AND ca.asset_id = ${albumAlias}.cover_fallback),
    (${allowed} ORDER BY (SELECT AVG(cr.value) FROM ratings cr WHERE cr.asset_id = ca.asset_id) DESC, ca.asset_id LIMIT 1))`
}

/** Anzahl Bilder, die dieser Betrachter im Album sieht, Videos eingeschlossen oder nur die Videos. */
export function countSql(viewer: Viewer, album: string, onlyVideos = false): string {
  return `(SELECT COUNT(*) FROM album_assets na ${onlyVideos ? 'JOIN asset_video nv ON nv.asset_id = na.asset_id ' : ''}WHERE na.album_id = ${album} AND ${assetSql(viewer, 'na.asset_id', 'na.album_id')})`
}

/** Offenes Album, wenn der Betrachter es sehen darf. Sonst undefined, ohne zu verraten, ob es existiert. */
export function findAlbum<T>(viewer: Viewer, id: string | number): T | undefined {
  return getDb().prepare(`SELECT a.* FROM albums a WHERE a.id = ? AND ${openSql(viewer)} AND ${albumSql(viewer, 'a.id')}`).get(id) as T | undefined
}

/** Neues Zuhause eines zusammengelegten Albums, wenn der Betrachter es sehen darf. */
export function movedTo(viewer: Viewer, id: string | number): number | null {
  const row = getDb().prepare('SELECT new_id FROM album_moved WHERE old_id = ?').get(id) as { new_id: number } | undefined
  return row && findAlbum(viewer, row.new_id) ? row.new_id : null
}

/** Alle Bilder eines Albums, die der Betrachter sieht. */
export function visibleAssets(viewer: Viewer, albumId: number): Set<string> {
  const rows = getDb()
    .prepare(`SELECT aa.asset_id FROM album_assets aa WHERE aa.album_id = ? AND ${assetSql(viewer, 'aa.asset_id', 'aa.album_id')}`)
    .all(albumId) as { asset_id: string }[]
  return new Set(rows.map((r) => r.asset_id))
}

/** Sieht der Betrachter dieses Bild in einem offenen Album (oder genau in `albumId`)? */
export function canSeeAsset(viewer: Viewer, assetId: string, albumId?: number): boolean {
  return !!getDb()
    .prepare(
      `SELECT 1 FROM album_assets aa JOIN albums a ON a.id = aa.album_id
       WHERE aa.asset_id = ? AND (? IS NULL OR aa.album_id = ?) AND ${openSql(viewer)}
       AND ${assetSql(viewer, 'aa.asset_id', 'aa.album_id')} LIMIT 1`
    )
    .get(assetId, albumId ?? null, albumId ?? null)
}

/**
 * Darf der Betrachter die Datei herunterladen? Eigene Beiträge immer, sonst nur
 * Bilder, die er über eine Gruppe mit Download sieht.
 */
export function downloadable(viewer: Viewer, assetIds: string[]): Set<string> {
  return throughGroups(viewer, 'can_download', assetIds)
}

/** Bei welchen Bildern darf der Betrachter die Namen der Personen sehen? Nur über eine Gruppe mit diesem Recht, auch bei eigenen Beiträgen. */
export function peopleVisible(viewer: Viewer, assetIds: string[]): Set<string> {
  return throughGroups({ ...viewer, userId: null }, 'can_people', assetIds)
}

/** Bilder, die der Betrachter über eine Gruppe mit dem Recht `right` sieht (oder als eigenen Beitrag). */
function throughGroups(viewer: Viewer, right: 'can_download' | 'can_people', assetIds: string[]): Set<string> {
  if (viewer.all) return new Set(assetIds)
  const db = getDb()
  const allowed = new Set((db.prepare(`SELECT id FROM groups WHERE ${right} = 1 AND is_public = 0`).all() as { id: number }[]).map((g) => g.id))
  const narrowed = { ...viewer, groups: viewer.groups.filter((g) => allowed.has(g)) }
  if (narrowed.groups.length === 0 && narrowed.userId === null) return new Set()
  const ok = db.prepare(
    `SELECT 1 FROM album_assets aa JOIN albums a ON a.id = aa.album_id
     WHERE aa.asset_id = ? AND a.is_visible = 1 AND a.gone_at IS NULL AND ${assetSql(narrowed, 'aa.asset_id', 'aa.album_id')} LIMIT 1`
  )
  return new Set(assetIds.filter((id) => ok.get(id)))
}

// ── Signierte Bildlinks für Mails ──
// Mailprogramme sind nicht angemeldet. Der Link gilt nur für dieses eine
// Vorschaubild und läuft ab.

const MAIL_LINK_DAYS = 60

function signature(assetId: string, expires: string): string | null {
  const secret = process.env.NEXTAUTH_SECRET
  return secret ? createHmac('sha256', secret).update(`mail-image:${assetId}:${expires}`).digest('hex') : null
}

/** Pfad des Vorschaubilds samt Signatur. */
export function signedPreviewPath(assetId: string): string {
  const expires = String(Date.now() + MAIL_LINK_DAYS * 24 * 60 * 60 * 1000)
  const sig = signature(assetId, expires)
  return `/api/proxy/thumbnail/${assetId}?size=preview${sig ? `&e=${expires}&s=${sig}` : ''}`
}

export function validSignature(assetId: string, expires: string | null, given: string | null): boolean {
  if (!expires || !given || !/^\d{1,15}$/.test(expires) || !/^[a-f0-9]{64}$/.test(given) || Number(expires) < Date.now()) return false
  const sig = signature(assetId, expires)
  return !!sig && timingSafeEqual(Buffer.from(sig), Buffer.from(given))
}
