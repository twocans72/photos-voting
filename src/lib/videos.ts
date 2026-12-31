import { execFile } from 'child_process'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'fs'
import path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import type { ReadableStream as NodeStream } from 'stream/web'
import { promisify } from 'util'
import { getDb } from './db'
import { getAsset, ImmichAsset, playback } from './immich'

// Videos in den Alben (Tabelle asset_video). Immich gibt beim Abspielen seine
// Webfassung heraus, oder, wenn keine nötig war, das Original samt Aufnahmeort.
// Ein Original verlässt die Website nie: Von solchen Videos liegt eine Kopie mit
// nur Bild und Ton in `videos` neben der Datenbank.

/**
 * new = noch nicht geprüft, immich = Webfassung von Immich, copy = eigene Kopie,
 * waiting = das Original läuft nicht in jedem Browser, es fehlt die Webfassung von Immich.
 */
type State = 'new' | 'immich' | 'copy' | 'waiting'

interface Row {
  asset_id: string
  state: State
  /** Grösse des Originals; so gross darf nichts sein, was von Immich hinausgeht */
  size: number | null
}

const run = promisify(execFile)
/** Ordner neben der Datenbank */
export const dataDir = (name: string) => path.join(path.dirname(process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'voting.db')), name)
const DIR = dataDir('videos')
const copyPath = (id: string) => path.join(DIR, `${id}.mp4`)

/** Merkt sich, welche Bilder eines Albums Videos sind. */
export function noteVideos(assets: ImmichAsset[]): void {
  const db = getDb()
  const add = db.prepare('INSERT INTO asset_video (asset_id, duration) VALUES (?, ?) ON CONFLICT(asset_id) DO UPDATE SET duration = excluded.duration WHERE duration IS NOT excluded.duration')
  db.transaction(() => {
    for (const a of assets) if (a.type === 'VIDEO') add.run(a.id, a.duration ?? null)
  })()
}

export const isVideo = (id: string) => !!getDb().prepare('SELECT 1 FROM asset_video WHERE asset_id = ?').get(id)

/** Alle bekannten Videos: Dauer in Sekunden und ob es schon etwas zum Abspielen gibt. */
export function videoInfo(): Map<string, { sec: number | null; ready: boolean }> {
  const rows = getDb().prepare('SELECT asset_id, duration, state FROM asset_video').all() as { asset_id: string; duration: number | null; state: State }[]
  return new Map(rows.map((r) => [r.asset_id, { sec: r.duration === null ? null : Math.round(r.duration / 1000), ready: r.state === 'immich' || r.state === 'copy' }]))
}

const setState = (id: string, state: State, size: number | null) => getDb().prepare('UPDATE asset_video SET state = ?, size = ? WHERE asset_id = ?').run(state, size, id)

/** Grösse der ganzen Datei hinter einer Antwort, auch wenn nur ein Stück davon kommt. */
function fullSize(res: Response): number | null {
  const n = res.status === 206 || res.status === 416 ? res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] : res.headers.get('content-length')
  return n ? Number(n) : null
}

/** Läuft die Datei in jedem Browser? Als MP4 gelesen und nur von der Platte, damit sie auf nichts anderes verweisen kann. */
const INPUT = ['-protocol_whitelist', 'file', '-f', 'mov']
interface Stream {
  codec_type: string
  codec_name?: string
  pix_fmt?: string
  width?: number
  height?: number
  disposition?: { attached_pic?: number }
}
async function probe(file: string): Promise<{ streams: Stream[]; duration: number }> {
  const show = 'stream=codec_type,codec_name,pix_fmt,width,height:stream_disposition=attached_pic:format=duration'
  const { stdout } = await run('ffprobe', ['-v', 'error', ...INPUT, '-show_entries', show, '-of', 'json', file], { timeout: 60_000 })
  const data = JSON.parse(stdout)
  return { streams: data.streams || [], duration: Math.round(Number(data.format?.duration) * 1000) || 0 }
}

/** Dauer in Millisekunden, oder null, wenn die Datei kein Video mit bewegtem Bild ist. */
export async function videoLength(file: string): Promise<number | null> {
  try {
    const { streams, duration } = await probe(file)
    return duration > 0 && streams.some((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) ? duration : null
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw err
    return null
  }
}

async function playable(file: string): Promise<boolean> {
  try {
    const { streams } = await probe(file)
    const picture = streams.find((s) => s.codec_type === 'video')
    const sound = streams.find((s) => s.codec_type === 'audio')
    // Über 1080p rechnet Immich selbst um; bei frisch hochgeladenen Videos ist es nur noch nicht so weit
    if (Math.min(picture?.width || 0, picture?.height || 0) > 1080) return false
    return picture?.codec_name === 'h264' && /^yuvj?420p$/.test(picture.pix_fmt || '') && (!sound || ['aac', 'mp3'].includes(sound.codec_name || ''))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw err // ffprobe fehlt: das sagt nichts über die Datei
    return false
  }
}

async function prepare(row: Row): Promise<void> {
  const id = row.asset_id
  const size = (await getAsset(id)).exifInfo?.fileSizeInByte
  if (!size) return // Immich hat die Datei noch nicht gelesen
  const stop = new AbortController()
  const head = await playback(id, 'bytes=0-0', stop.signal)
  const total = head.ok ? fullSize(head) : null
  stop.abort()
  if (!total) return
  if (total !== size) return void setState(id, 'immich', size)
  if (row.state === 'waiting') return
  const raw = path.join(DIR, `${id}.part`)
  const clean = path.join(DIR, `${id}.tmp`)
  try {
    const res = await playback(id, null)
    if (!res.ok || !res.body) return
    await pipeline(Readable.fromWeb(res.body as NodeStream), createWriteStream(raw))
    if (!(await playable(raw))) return void setState(id, 'waiting', size)
    // Nur die erste Bild- und Tonspur, ohne Neuberechnung; Ort, Datum und Datenspuren (DJI, GoPro) fallen weg
    await run(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-y', ...INPUT, '-i', raw, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1', '-movflags', '+faststart', '-f', 'mp4', clean],
      { timeout: 30 * 60_000 }
    )
    renameSync(clean, copyPath(id))
    setState(id, 'copy', size)
  } finally {
    rmSync(raw, { force: true })
    rmSync(clean, { force: true })
  }
}

let running = false

/** Macht neue Videos abspielbar, eines nach dem anderen, und räumt Kopien weg, die niemand mehr braucht. */
export async function prepareVideos(): Promise<void> {
  if (running) return
  running = true
  try {
    const db = getDb()
    mkdirSync(DIR, { recursive: true })
    db.prepare('DELETE FROM asset_video WHERE asset_id NOT IN (SELECT asset_id FROM album_assets)').run()
    const copies = new Set((db.prepare("SELECT asset_id FROM asset_video WHERE state = 'copy'").all() as { asset_id: string }[]).map((r) => `${r.asset_id}.mp4`))
    for (const f of readdirSync(DIR)) if (/^[0-9a-f-]{36}\.(mp4|part|tmp)$/.test(f) && !copies.delete(f)) rmSync(path.join(DIR, f), { force: true })
    for (const f of copies) setState(f.slice(0, -4), 'new', null) // Datei fehlt, z.B. nach dem Zurückspielen der Datenbank
    // Zuerst, was Besucher sehen
    const queue = db
      .prepare(
        `SELECT v.asset_id, v.state, v.size FROM asset_video v JOIN album_assets aa ON aa.asset_id = v.asset_id JOIN albums a ON a.id = aa.album_id
         WHERE v.state IN ('new', 'waiting') GROUP BY v.asset_id ORDER BY MAX(a.is_visible) DESC, v.state`
      )
      .all() as Row[]
    for (const row of queue) {
      try {
        await prepare(row)
      } catch (err) {
        console.error(`[video] ${row.asset_id} liess sich nicht vorbereiten:`, err)
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return // ohne ffmpeg geht es bei keinem
      }
    }
  } finally {
    running = false
  }
}

const HEADERS = { 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4', 'X-Content-Type-Options': 'nosniff' }

function sendCopy(id: string, range: string | null): Response {
  const size = statSync(copyPath(id)).size
  const m = range?.match(/^bytes=(\d*)-(\d*)$/)
  let from = 0
  let to = size - 1
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      from = Number(m[1])
      if (m[2]) to = Math.min(to, Number(m[2]))
    } else from = Math.max(0, size - Number(m[2]))
    if (from > to) return new Response(null, { status: 416, headers: { ...HEADERS, 'Content-Range': `bytes */${size}` } })
  }
  const body = Readable.toWeb(createReadStream(copyPath(id), { start: from, end: to })) as unknown as ReadableStream
  const part = !!m && !!(m[1] || m[2])
  return new Response(body, { status: part ? 206 : 200, headers: { ...HEADERS, 'Content-Length': String(to - from + 1), ...(part ? { 'Content-Range': `bytes ${from}-${to}/${size}` } : {}) } })
}

/**
 * Video zum Abspielen, ganz oder stückweise, oder null, solange es keine Fassung ohne
 * Aufnahmeort gibt. Die Rechte prüft der Aufrufer.
 */
export async function openVideo(id: string, range: string | null, signal: AbortSignal): Promise<Response | null> {
  const row = getDb().prepare('SELECT asset_id, state, size FROM asset_video WHERE asset_id = ?').get(id) as Row | undefined
  if (row?.state === 'copy' && existsSync(copyPath(id))) return sendCopy(id, range)
  if (row?.state !== 'immich') return null
  const stop = new AbortController()
  const res = await playback(id, range, AbortSignal.any([signal, stop.signal]))
  const total = fullSize(res)
  // Immich kann seine Webfassung wieder löschen und gäbe dann das Original heraus
  if (total && total === row.size) {
    stop.abort()
    setState(id, 'new', null)
    void prepareVideos().catch((err) => console.error('[video]', err))
    return null
  }
  if (!total || !(res.ok || res.status === 416)) {
    stop.abort()
    return null
  }
  const headers = new Headers(HEADERS)
  for (const h of ['content-length', 'content-range']) if (res.headers.get(h)) headers.set(h, res.headers.get(h)!)
  return new Response(res.body, { status: res.status, headers })
}
