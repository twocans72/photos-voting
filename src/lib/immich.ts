import { randomUUID } from 'crypto'
import { createReadStream, statSync } from 'fs'
import { IncomingMessage, request as httpRequest } from 'http'
import { request as httpsRequest } from 'https'
import { pipeline } from 'stream/promises'

const IMMICH_URL = process.env.IMMICH_URL || 'http://immich:2283'
const IMMICH_API_KEY = process.env.IMMICH_API_KEY || ''
const headers = {
  'x-api-key': IMMICH_API_KEY,
  'Content-Type': 'application/json',
}
export interface ImmichAlbum {
  id: string
  albumName: string
  description: string
  assetCount: number
  albumThumbnailAssetId: string | null
  createdAt: string
  updatedAt: string
  assets?: ImmichAsset[]
}
export interface ImmichAsset {
  id: string
  ownerId?: string
  originalFileName: string
  fileCreatedAt: string
  fileModifiedAt: string
  localDateTime?: string
  updatedAt?: string
  type: 'IMAGE' | 'VIDEO'
  thumbhash: string | null
  width?: number
  height?: number
  /** nur bei Videos, in Millisekunden */
  duration?: number | null
  exifInfo?: {
    make?: string
    model?: string
    lensModel?: string
    fNumber?: number
    focalLength?: number
    iso?: number
    exposureTime?: string
    latitude?: number
    longitude?: number
    city?: string
    country?: string
    description?: string
    exifImageWidth?: number
    exifImageHeight?: number
    fileSizeInByte?: number | null
  }
  // nur in der Einzelabfrage
  owner?: { name: string } | null
  tags?: { name: string; value: string }[]
  people?: { name: string; isHidden: boolean }[]
}
export async function getAlbums(): Promise<ImmichAlbum[]> {
  const res = await fetch(`${IMMICH_URL}/api/albums`, {
    headers,
    cache: 'no-store', // der Abgleich will den jetzigen Stand, sonst fehlt ein neues Album minutenlang,
  })
  if (!res.ok) throw new Error(`Immich API error: ${res.status}`)
  return res.json()
}
export async function getAlbum(albumId: string): Promise<ImmichAlbum> {
  const res = await fetch(`${IMMICH_URL}/api/albums/${albumId}`, {
    headers,
    next: { revalidate: 60 },
  })
  if (!res.ok) throw new Error(`Immich API error: ${res.status}`)
  return res.json()
}
interface SearchMetadataResponse {
  assets: {
    items: ImmichAsset[]
    nextPage: string | null
  }
}
const SEARCH_PAGE_SIZE = 1000
export class ImmichApiError extends Error {
  status: number
  constructor(status: number, endpoint: string) {
    super(`Immich API error ${status} on ${endpoint}`)
    this.status = status
  }
}
// Immich v3 removed `assets` from the album response (immich-app/immich#27835).
// The metadata search endpoint works on old and new versions and supports paging.
export async function getAlbumAssets(albumId: string, withExif = true): Promise<ImmichAsset[]> {
  const all: ImmichAsset[] = []
  let page = 1
  for (;;) {
    const res = await fetch(`${IMMICH_URL}/api/search/metadata`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ albumIds: [albumId], withExif, size: SEARCH_PAGE_SIZE, page }),
      cache: 'no-store',
    })
    if (!res.ok) throw new ImmichApiError(res.status, 'POST /api/search/metadata')
    const data = (await res.json()) as SearchMetadataResponse
    const items = data.assets?.items || []
    all.push(...items)
    if (!data.assets?.nextPage || items.length === 0) break
    page = parseInt(data.assets.nextPage, 10)
    if (!Number.isFinite(page) || page <= 0) break
  }
  return all
}
/** Ein Bild mit Aufnahmedaten, Stichworten und Personen; die Albumabfrage liefert keine Stichworte. */
export async function getAsset(assetId: string): Promise<ImmichAsset> {
  return call(IMMICH_API_KEY, 'GET', `/api/assets/${assetId}`)
}

/** Videodatei zum Abspielen: die Webfassung von Immich, oder das Original, wenn es keine gibt. */
export function playback(assetId: string, range: string | null, signal?: AbortSignal): Promise<Response> {
  return fetch(`${IMMICH_URL}/api/assets/${assetId}/video/playback`, { headers: { 'x-api-key': IMMICH_API_KEY, ...(range ? { Range: range } : {}) }, cache: 'no-store', signal })
}

/**
 * Bildsuche von Immich: alle Fotos der Alben, das ähnlichste zuerst. Immich kennt
 * keine Grenze zwischen Treffer und Nicht-Treffer, es ordnet nur. Die Form mit
 * `filter` findet auch Beiträge von «Gäste»; die ältere nur eigene Bilder.
 */
export async function rankByText(query: string, language: string, immichAlbumIds: string[]): Promise<string[]> {
  const body = { query, language, size: 1000, filter: { albumIds: { any: immichAlbumIds }, type: { eq: 'IMAGE' } } }
  const r = await call<SearchMetadataResponse>(IMMICH_API_KEY, 'POST', '/api/search/smart', body)
  return (r.assets?.items || []).map((a) => a.id)
}

// ── Timeline ──
// Wie in Immich selbst: ohne Archiv, gesperrten Ordner und Papierkorb, nur Bilder des Betreibers.
const TIMELINE = 'visibility=timeline&isTrashed=false&order=desc'

/** Monate der Timeline (`2026-11-01`) mit der Anzahl ihrer Fotos und Videos, der neuste zuerst. */
export async function timelineMonths(): Promise<{ month: string; count: number }[]> {
  const r = await call<{ timeBucket: string; count: number }[]>(IMMICH_API_KEY, 'GET', `/api/timeline/buckets?${TIMELINE}`)
  return r.map((b) => ({ month: b.timeBucket.slice(0, 10), count: b.count }))
}

export interface TimelineItem {
  id: string
  ratio: number
  video: boolean
  /** Tag der Aufnahme nach der Uhr am Ort */
  day: string
}

/** Fotos und Videos eines Monats. Immich schickt je Angabe eine eigene Liste. */
export async function timelineMonth(month: string): Promise<TimelineItem[]> {
  const r = await call<{ id: string[]; ratio: number[]; isImage: boolean[]; fileCreatedAt: string[]; localOffsetHours: number[] }>(IMMICH_API_KEY, 'GET', `/api/timeline/bucket?${TIMELINE}&timeBucket=${month}`)
  return r.id.map((id, i) => {
    const utc = r.fileCreatedAt[i]
    const local = Date.parse(/Z$|[+-]\d\d:\d\d$/.test(utc) ? utc : `${utc}Z`) + (r.localOffsetHours[i] || 0) * 60 * 60 * 1000
    return { id, ratio: r.ratio[i] || 1, video: !r.isImage[i], day: new Date(local).toISOString().slice(0, 10) }
  })
}

// Ändern darf die Website am Bestand des Betreibers nur dreierlei: Bilder in den
// Papierkorb legen (und zurückholen), zu Alben hinzufügen und aus Alben nehmen. Dafür gibt es einen
// eigenen Schlüssel; der Leseschlüssel bleibt ein Leseschlüssel.
const EDIT_KEY = process.env.IMMICH_EDIT_API_KEY || ''

export function editConfigured(): boolean {
  return !!EDIT_KEY
}

/** Legt Bilder in den Papierkorb von Immich. Nie endgültig: `force` bleibt aus. */
export async function trashOwn(ids: string[]): Promise<void> {
  await call(EDIT_KEY, 'DELETE', '/api/assets', { ids, force: false })
}

export async function restoreOwn(ids: string[]): Promise<void> {
  await call(EDIT_KEY, 'POST', '/api/trash/restore/assets', { ids })
}

/** Fügt Bilder zu einem Album hinzu und zählt, wie viele neu sind und wie viele schon darin lagen. */
export async function addOwnToAlbum(immichAlbumId: string, ids: string[]): Promise<{ added: number; already: number }> {
  const r = await call<{ success: boolean; error?: string }[]>(EDIT_KEY, 'PUT', `/api/albums/${immichAlbumId}/assets`, { ids })
  const added = r.filter((x) => x.success).length
  const already = r.filter((x) => !x.success && x.error === 'duplicate').length
  if (ids.length && added + already === 0) throw new ImmichApiError(403, `PUT /api/albums/…/assets (${r[0]?.error})`)
  return { added, already }
}

/** Nimmt Bilder aus einem Album; in Immich bleiben sie. Zählt, wie viele wirklich darin lagen. */
export async function removeOwnFromAlbum(immichAlbumId: string, ids: string[]): Promise<number> {
  const r = await call<{ success: boolean; error?: string }[]>(EDIT_KEY, 'DELETE', `/api/albums/${immichAlbumId}/assets`, { ids })
  const refused = r.find((x) => !x.success && x.error !== 'not_found')
  const removed = r.filter((x) => x.success).length
  if (refused && removed === 0) throw new ImmichApiError(403, `DELETE /api/albums/…/assets (${refused.error})`)
  return removed
}

// ── Hochladen ──
// Beiträge gehören dem Immich-Benutzer «Gäste» und laufen über dessen eigenen
// Schlüssel. So landen sie nicht in der Timeline des Betreibers, und mit diesem
// Schlüssel lassen sich nur Beiträge löschen.

const UPLOAD_KEY = process.env.IMMICH_UPLOAD_API_KEY || ''

export function uploadConfigured(): boolean {
  return !!UPLOAD_KEY
}

async function call<R>(key: string, method: string, path: string, body?: unknown): Promise<R> {
  const form = body instanceof FormData
  const res = await fetch(`${IMMICH_URL}${path}`, {
    method,
    headers: { 'x-api-key': key, ...(form || body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  })
  if (!res.ok) throw new ImmichApiError(res.status, `${method} ${path}`)
  const text = await res.text()
  return (text ? JSON.parse(text) : null) as R
}

let guest: string | null = null
/** ID des Immich-Benutzers, dem die Beiträge gehören. */
export async function guestUserId(): Promise<string> {
  if (!guest) guest = (await call<{ id: string }>(UPLOAD_KEY, 'GET', '/api/users/me')).id
  return guest
}

/** Teilt das Album mit «Gäste» als Bearbeiter, sonst dürfte dieser Benutzer keine Bilder hineinlegen. */
export async function shareWithGuests(immichAlbumId: string): Promise<void> {
  await call(IMMICH_API_KEY, 'PUT', `/api/albums/${immichAlbumId}/users`, { albumUsers: [{ userId: await guestUserId(), role: 'editor' }] })
}

/** Eine Datei auf der Platte, für Videos */
export interface DiskFile {
  path: string
  mime: string
}

/**
 * Lädt eine Datei hoch. `duplicate`: Diese Datei liegt bei «Gäste» schon, allenfalls im Papierkorb.
 * Eine Datei von der Platte geht als Datenstrom hinaus: `fetch` mit FormData hielte sie ganz im Speicher.
 */
export async function uploadAsset(file: Blob | DiskFile, filename: string, date: Date): Promise<{ id: string; duplicate: boolean }> {
  const fields = { fileCreatedAt: date.toISOString(), fileModifiedAt: date.toISOString(), filename }
  let r: { id: string; status: string }
  if (file instanceof Blob) {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    form.set('assetData', file, filename)
    r = await call(UPLOAD_KEY, 'POST', '/api/assets', form)
  } else r = await uploadFromDisk(file, fields)
  return { id: r.id, duplicate: r.status === 'duplicate' }
}

async function uploadFromDisk(file: DiskFile, fields: Record<string, string>): Promise<{ id: string; status: string }> {
  const boundary = `----${randomUUID()}`
  // Der Name enthält nach contributions.ts weder Anführungszeichen noch Umbrüche
  const head = Buffer.from(
    Object.entries(fields)
      .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
      .join('') + `--${boundary}\r\nContent-Disposition: form-data; name="assetData"; filename="${fields.filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  const url = new URL('/api/assets', IMMICH_URL)
  const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
    method: 'POST',
    headers: { 'x-api-key': UPLOAD_KEY, 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': head.length + statSync(file.path).size + tail.length },
    timeout: 10 * 60_000, // ohne jede Bewegung
  })
  req.on('timeout', () => req.destroy(new Error('Immich antwortet nicht')))
  const answer = new Promise<IncomingMessage>((resolve, reject) => req.once('response', resolve).once('error', reject))
  const sent = pipeline(async function* () {
    yield head
    yield* createReadStream(file.path)
    yield tail
  }, req)
  // Lehnt Immich ab, bevor alles gesendet ist, zählt seine Antwort und nicht der Abbruch
  sent.catch(() => {})
  const res = await answer
  let text = ''
  for await (const part of res.setEncoding('utf8')) text += part
  if (!res.statusCode || res.statusCode >= 300) {
    req.destroy()
    throw new ImmichApiError(res.statusCode || 0, 'POST /api/assets')
  }
  return JSON.parse(text)
}

export async function addToAlbum(immichAlbumId: string, assetId: string): Promise<void> {
  const [r] = await call<{ success: boolean; error?: string }[]>(UPLOAD_KEY, 'PUT', `/api/albums/${immichAlbumId}/assets`, { ids: [assetId] })
  if (!r?.success && r?.error !== 'duplicate') throw new ImmichApiError(403, `PUT /api/albums/…/assets (${r?.error})`)
}

/** Legt einen Beitrag in den Papierkorb von «Gäste»; Immich leert ihn nach seiner Frist. */
export async function trashAsset(assetId: string): Promise<void> {
  try {
    await call(UPLOAD_KEY, 'DELETE', '/api/assets', { ids: [assetId], force: false })
  } catch (err) {
    // 400 heisst bei Immich auch «gibt es nicht»: dann ist nichts mehr zu löschen
    if (!(err instanceof ImmichApiError && err.status === 400)) throw err
  }
}

export async function restoreAsset(assetId: string): Promise<void> {
  await call(UPLOAD_KEY, 'POST', '/api/trash/restore/assets', { ids: [assetId] })
}

export { IMMICH_URL, IMMICH_API_KEY }
