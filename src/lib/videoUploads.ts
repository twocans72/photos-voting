import { randomUUID } from 'crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync } from 'fs'
import path from 'path'
import { detectType, place } from './contributions'
import { getDb } from './db'
import type { User } from './users'
import { dataDir, prepareVideos, videoLength } from './videos'

// Videos hochladen (Tabelle video_uploads): Der Browser schickt Stücke, sie wachsen in
// `uploads` neben der Datenbank zu einer Datei. Ist sie vollständig und wirklich ein Video,
// geht sie im Hintergrund an Immich, denn der Reverse Proxy wartet nur 60 Sekunden.

export const MAX_VIDEO_BYTES = 2 * 1024 ** 3
export const MAX_VIDEO_BYTES_PER_DAY = 20 * 1024 ** 3
export const CHUNK = 10 * 1024 * 1024
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

type State = 'receiving' | 'queued' | 'done' | 'failed'
export interface Upload {
  id: string
  user_id: number
  album_id: number
  name: string
  size: number
  date: number
  group_ids: string
  state: State
  error: string | null
  created_at: number
  updated_at: number
}
/** Was der Dialog über ein Video erfährt, das noch nicht im Album liegt. */
export interface PendingVideo {
  id: string
  name: string
  state: Exclude<State, 'done'>
  error: string | null
}

const DIR = dataDir('uploads')
const filePath = (id: string) => path.join(DIR, id)
export const received = (id: string) => (existsSync(filePath(id)) ? statSync(filePath(id)).size : 0)

export function ownUpload(userId: number, id: string): Upload | undefined {
  return getDb().prepare('SELECT * FROM video_uploads WHERE id = ? AND user_id = ?').get(id, userId) as Upload | undefined
}

export function uploadsOf(userId: number, albumId: number): PendingVideo[] {
  return getDb().prepare("SELECT id, name, state, error FROM video_uploads WHERE user_id = ? AND album_id = ? AND state != 'done' ORDER BY created_at DESC").all(userId, albumId) as PendingVideo[]
}

/** Beginnt einen Upload, oder findet den abgebrochenen derselben Datei wieder. */
export function beginUpload(userId: number, albumId: number, file: { name: string; size: number; date: number }, groups: number[]): { id: string; received: number } | { error: 'too_many' } {
  const db = getDb()
  const now = Date.now()
  const old = db
    .prepare("SELECT id FROM video_uploads WHERE user_id = ? AND album_id = ? AND name = ? AND size = ? AND date = ? AND state = 'receiving'")
    .get(userId, albumId, file.name, file.size, file.date) as { id: string } | undefined
  if (old) {
    db.prepare('UPDATE video_uploads SET group_ids = ?, updated_at = ? WHERE id = ?').run(groups.join(','), now, old.id)
    return { id: old.id, received: received(old.id) }
  }
  const today = db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM video_uploads WHERE user_id = ? AND created_at > ?').get(userId, now - DAY) as { n: number }
  if (today.n + file.size > MAX_VIDEO_BYTES_PER_DAY) return { error: 'too_many' }
  const id = randomUUID()
  db.prepare('INSERT INTO video_uploads (id, user_id, album_id, name, size, date, group_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, userId, albumId, file.name, file.size, file.date, groups.join(','), now, now)
  return { id, received: 0 }
}

/**
 * Hängt ein Stück an, wenn es genau dort weitergeht, wo die Datei aufhört. Prüfen und
 * Schreiben laufen ohne Unterbruch: Zwei Anfragen fürs selbe Stück kommen sich nicht in die Quere.
 */
export function append(upload: Upload, offset: number, chunk: Buffer): boolean {
  if (offset !== received(upload.id) || offset + chunk.length > upload.size) return false
  mkdirSync(DIR, { recursive: true })
  appendFileSync(filePath(upload.id), chunk)
  getDb().prepare('UPDATE video_uploads SET updated_at = ? WHERE id = ?').run(Date.now(), upload.id)
  return true
}

function head(id: string): Buffer {
  const b = Buffer.alloc(12)
  const fd = openSync(filePath(id), 'r')
  try {
    readSync(fd, b, 0, 12, 0)
  } finally {
    closeSync(fd)
  }
  return b
}

/** Beginnt die Datei wie ein MP4 oder MOV? So fällt anderes schon nach dem ersten Stück auf. */
export function looksLikeVideo(id: string): boolean {
  const b = head(id)
  return !detectType(b) && /^(ftyp|moov|mdat|wide|free|skip)$/.test(b.toString('latin1', 4, 8))
}

const lengthOf = async (id: string) => (detectType(head(id)) ? null : videoLength(filePath(id)))

/** Prüft die vollständige Datei und stellt sie in die Warteschlange. false = kein Video, alles ist wieder weg. */
export async function finish(upload: Upload): Promise<boolean> {
  if ((await lengthOf(upload.id)) === null) {
    dropUpload(upload.id)
    return false
  }
  getDb().prepare("UPDATE video_uploads SET state = 'queued', updated_at = ? WHERE id = ? AND state = 'receiving'").run(Date.now(), upload.id)
  void handOver().catch((err) => console.error('[video] Weitergabe an Immich fehlgeschlagen:', err))
  return true
}

let current: string | null = null

/** Bricht einen Upload ab. false, solange er gerade an Immich geht. */
export function dropUpload(id: string): boolean {
  if (current === id) return false
  getDb().prepare('DELETE FROM video_uploads WHERE id = ?').run(id)
  rmSync(filePath(id), { force: true })
  return true
}

/** Räumt weg, was abgebrochen, gelöscht oder schon lange fertig ist. */
function tidy(): void {
  const db = getDb()
  const now = Date.now()
  db.prepare("DELETE FROM video_uploads WHERE (state = 'receiving' AND updated_at < ?) OR (state IN ('done', 'failed') AND updated_at < ?)").run(now - DAY, now - DAY)
  // Immich war eine Woche lang nicht zu erreichen oder nimmt die Datei nicht an
  db.prepare("UPDATE video_uploads SET state = 'failed', error = 'immich', updated_at = ? WHERE state = 'queued' AND created_at < ?").run(now, now - 7 * DAY)
  if (!existsSync(DIR)) return
  const keep = new Set((db.prepare("SELECT id FROM video_uploads WHERE state IN ('receiving', 'queued')").all() as { id: string }[]).map((r) => r.id))
  for (const f of readdirSync(DIR)) if (/^[0-9a-f-]{36}$/.test(f) && !keep.has(f) && f !== current) rmSync(filePath(f), { force: true })
}

async function handOne(u: Upload): Promise<boolean> {
  const db = getDb()
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(u.user_id) as User
  const album = db.prepare('SELECT id, immich_id FROM albums WHERE id = ?').get(u.album_id) as { id: number; immich_id: string }
  const duration = await lengthOf(u.id)
  if (duration === null) throw new Error('Die Datei ist kein Video mehr')
  const there = db.prepare('SELECT 1 FROM groups WHERE id = ?')
  const groups = u.group_ids.split(',').filter(Boolean).map(Number).filter((g) => there.get(g))
  const mov = head(u.id).toString('latin1', 8, 12) === 'qt  '
  const file = { path: filePath(u.id), mime: mov ? 'video/quicktime' : 'video/mp4' }
  const result = await place(user, album, file, mov ? 'mov' : 'mp4', u.name, new Date(u.date), groups, duration)
  if ('error' in result && result.error === 'immich') return false // nächster Takt
  db.prepare('UPDATE video_uploads SET state = ?, error = ?, updated_at = ? WHERE id = ?').run('error' in result ? 'failed' : 'done', 'error' in result ? result.error : null, Date.now(), u.id)
  rmSync(filePath(u.id), { force: true })
  return !('error' in result)
}

/** Gibt fertige Uploads an Immich weiter, einen nach dem anderen. Was scheitert, versucht der nächste Takt wieder. */
export async function handOver(): Promise<void> {
  if (current) return
  tidy()
  const db = getDb()
  const tried = new Set<string>()
  let placed = false
  for (;;) {
    const u = (db.prepare("SELECT * FROM video_uploads WHERE state = 'queued' ORDER BY updated_at").all() as Upload[]).find((r) => !tried.has(r.id))
    if (!u) break
    tried.add(u.id)
    current = u.id
    try {
      placed = (await handOne(u)) || placed
    } catch (err) {
      console.error(`[video] Upload ${u.id} kam nicht bei Immich an:`, err)
    } finally {
      current = null
    }
  }
  // Immich liest die Datei erst nach dem Hochladen; nicht auf den nächsten Takt warten
  if (placed) setTimeout(() => void prepareVideos().catch((err) => console.error('[video]', err)), 45_000).unref()
}
