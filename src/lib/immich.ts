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
  }
  // nur in der Einzelabfrage
  tags?: { name: string; value: string }[]
  people?: { name: string; isHidden: boolean }[]
}
export async function getAlbums(): Promise<ImmichAlbum[]> {
  const res = await fetch(`${IMMICH_URL}/api/albums`, {
    headers,
    next: { revalidate: 300 },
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

/** Lädt eine Datei hoch. `duplicate`: Diese Datei liegt bei «Gäste» schon, allenfalls im Papierkorb. */
export async function uploadAsset(file: Buffer, type: string, filename: string, date: Date): Promise<{ id: string; duplicate: boolean }> {
  const form = new FormData()
  form.set('fileCreatedAt', date.toISOString())
  form.set('fileModifiedAt', date.toISOString())
  form.set('filename', filename)
  form.set('assetData', new Blob([new Uint8Array(file)], { type }), filename)
  const r = await call<{ id: string; status: string }>(UPLOAD_KEY, 'POST', '/api/assets', form)
  return { id: r.id, duplicate: r.status === 'duplicate' }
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
