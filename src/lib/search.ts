import { albumSql, assetSql, canSeeAsset, downloadable, openSql, peopleVisible, Viewer } from './access'
import { ownContributions } from './contributions'
import { creditsFor } from './credits'
import { getDb } from './db'
import { rankByText } from './immich'
import type { Counts, Stats } from './photo'
import type { Found, SearchAlbum } from './searchFilter'
import { videoInfo } from './videos'
import { getVotingStatus } from '@/types'
import type { Album } from '@/types'

// Vermerke aus dem Import, keine Motive: «googlephotos», «googlephotos-3»
const INTERNAL_TAG = /^googlephotos(-\d+)?$/i

/** Hasselblad hängt die Brennweite an: «XCD 35-100E@35» und «…@100» sind dasselbe Objektiv. */
const lensName = (lens: string | null) => lens?.replace(/@\d+(\.\d+)?$/, '') || null

interface Row {
  asset_id: string
  album_ids: string
  name: string
  date: string
  day: string
  w: number
  h: number
  camera: string | null
  lens: string | null
  focal: number | null
  f: number | null
  exp: string | null
  iso: number | null
  country: string | null
  place: string | null
  tags: string
  people: string
}

/**
 * Alle Bilder, die der Betrachter sehen darf, mit den Werten zum Filtern, neueste
 * zuerst. Gefiltert und gezählt wird im Browser: Er bekommt nur Erlaubtes, also
 * können auch die Trefferzahlen nichts über verborgene Bilder verraten.
 */
export function searchable(viewer: Viewer, user: { id: number } | null, visitor: string | null): { photos: Found[]; albums: SearchAlbum[]; mine: Record<string, number>; favs: string[]; all: Stats } {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT m.*, GROUP_CONCAT(aa.album_id) AS album_ids
       FROM album_assets aa JOIN albums a ON a.id = aa.album_id JOIN asset_meta m ON m.asset_id = aa.asset_id
       WHERE ${openSql(viewer)} AND ${assetSql(viewer, 'aa.asset_id', 'aa.album_id')}
       GROUP BY m.asset_id ORDER BY m.date DESC, m.asset_id`
    )
    .all() as Row[]
  const ids = rows.map((r) => r.asset_id)
  const visible = new Set(ids)
  const by = creditsFor()
  const dl = downloadable(viewer, ids)
  const videos = videoInfo()
  const own = ownContributions(viewer.userId)
  const named = peopleVisible(viewer, ids)
  // Ein Stichwort, das zugleich der Name einer Person ist, verriete sie ohne das Recht dazu
  const names = new Set<string>()
  for (const r of db.prepare("SELECT people FROM asset_meta WHERE people != '[]'").all() as { people: string }[]) {
    for (const n of JSON.parse(r.people) as string[]) names.add(n.toLowerCase())
  }

  const photos = rows.map((r): Found => {
    const people = named.has(r.asset_id)
    const tags = (JSON.parse(r.tags) as string[]).filter((t) => !INTERNAL_TAG.test(t))
    return {
      id: r.asset_id,
      w: r.w,
      h: r.h,
      date: r.date,
      name: r.name,
      by: by(r.asset_id),
      dl: dl.has(r.asset_id) && videos.get(r.asset_id)?.ready !== false,
      video: videos.get(r.asset_id),
      own: own.has(r.asset_id),
      exif: { camera: r.camera, lens: lensName(r.lens), focal: r.focal, f: r.f, exp: r.exp, iso: r.iso },
      day: r.day,
      albums: r.album_ids.split(',').map(Number),
      country: r.country,
      place: r.place,
      tags: people ? tags : tags.filter((t) => !names.has(t.toLowerCase())),
      people: people ? JSON.parse(r.people) : [],
    }
  })

  const used = new Set(photos.flatMap((p) => p.albums))
  const albums = (db.prepare('SELECT * FROM albums ORDER BY sort_order ASC').all() as Album[])
    .filter((a) => used.has(a.id))
    .map((a) => ({ id: a.id, title: a.title_de || a.title, title_en: a.title_en || null, open: getVotingStatus(a).isOpen, hidden: !a.is_visible }))

  const all: Stats = {}
  for (const r of db.prepare('SELECT asset_id, value, COUNT(*) AS c FROM ratings GROUP BY asset_id, value').all() as { asset_id: string; value: number; c: number }[]) {
    if (visible.has(r.asset_id)) (all[r.asset_id] ||= [0, 0, 0, 0] as Counts)[r.value - 1] = r.c
  }
  const mine: Record<string, number> = {}
  const votes = user
    ? db.prepare('SELECT asset_id, value FROM ratings WHERE user_id = ?').all(user.id)
    : visitor
      ? db.prepare('SELECT asset_id, value FROM ratings WHERE user_id IS NULL AND visitor = ?').all(visitor)
      : []
  for (const r of votes as { asset_id: string; value: number }[]) if (visible.has(r.asset_id)) mine[r.asset_id] = r.value
  const favs = user
    ? (db.prepare('SELECT asset_id FROM favorites WHERE user_id = ?').all(user.id) as { asset_id: string }[]).map((r) => r.asset_id).filter((id) => visible.has(id))
    : []
  return { photos, albums, mine, favs, all }
}

/** So viele der ähnlichsten Fotos gelten als Treffer. */
const TEXT_HITS = 60

/**
 * Freitext: die ähnlichsten Fotos unter denen, die der Betrachter sehen darf, bestes
 * zuerst. `only` grenzt auf gewählte Alben ein, damit deren Fotos nicht hinter
 * ähnlicheren aus anderen Alben wegfallen.
 */
export async function textHits(viewer: Viewer, query: string, lang: 'de' | 'en', only: number[]): Promise<string[]> {
  const open = getDb()
    .prepare(`SELECT a.id, a.immich_id FROM albums a WHERE ${openSql(viewer)} AND ${albumSql(viewer, 'a.id')}`)
    .all() as { id: number; immich_id: string }[]
  const albums = only.length ? open.filter((a) => only.includes(a.id)) : open
  if (albums.length === 0) return []
  const hits: string[] = []
  for (const id of await rankByText(query, lang, albums.map((a) => a.immich_id))) {
    if (canSeeAsset(viewer, id)) hits.push(id)
    if (hits.length === TEXT_HITS) break
  }
  return hits
}
