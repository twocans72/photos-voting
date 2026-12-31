import { canSeeAsset, downloadable, Viewer } from './access'
import { IMMICH_API_KEY, IMMICH_URL } from './immich'
import { Clean, stripMetadata } from './strip'
import { isVideo, openVideo, videoInfo } from './videos'

export const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Welche dieser Bilder darf der Betrachter herunterladen? Videos erst, wenn es eine Fassung ohne Aufnahmeort gibt. Der Admin alle, auch aus der Timeline ohne Album. */
export function allowedDownloads(viewer: Viewer, ids: string[]): string[] {
  const videos = videoInfo()
  const real = Array.from(new Set(ids)).filter((id) => ASSET_ID.test(id) && videos.get(id)?.ready !== false)
  if (viewer.all) return real
  const ok = downloadable(viewer, real)
  return real.filter((id) => ok.has(id) && canSeeAsset(viewer, id))
}

/**
 * Datei in voller Grösse, ohne Standort und andere Aufnahmedaten. JPEG und PNG
 * bleiben unverändert in der Qualität; von anderen Formaten (HEIC) kommt das JPEG,
 * das Immich daraus gemacht hat. Null, wenn sich nichts bereinigen lässt.
 */
export async function cleanFile(assetId: string): Promise<Clean | null> {
  for (const path of ['original', 'thumbnail?size=fullsize', 'thumbnail?size=preview']) {
    const stop = new AbortController()
    const res = await fetch(`${IMMICH_URL}/api/assets/${assetId}/${path}`, { headers: { 'x-api-key': IMMICH_API_KEY }, cache: 'no-store', signal: stop.signal })
    // Erst am Typ entscheiden: ein RAW muss nicht ganz in den Speicher
    if (!res.ok || !/^image\/(jpeg|png)/.test(res.headers.get('content-type') || '')) {
      stop.abort()
      continue
    }
    const clean = stripMetadata(Buffer.from(await res.arrayBuffer()))
    if (clean) return clean
  }
  return null
}

/** Dieselbe Fassung wie beim Abspielen, als Datei: höchstens 1080p, ohne Aufnahmeort. Null, wenn es (noch) keine gibt. */
export async function cleanVideo(assetId: string, range: string | null, signal: AbortSignal): Promise<Response | null> {
  const res = await openVideo(assetId, range, signal).catch(() => null)
  res?.headers.set('Content-Disposition', `attachment; filename="${fileName(assetId, 'mp4')}"`)
  return res
}
export { isVideo }

export const fileName = (assetId: string, ext: string) => `peduzzi-photos-${assetId.slice(0, 8)}.${ext}`
