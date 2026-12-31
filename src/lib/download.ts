import { canSeeAsset, downloadable, Viewer } from './access'
import { getDb } from './db'
import { IMMICH_API_KEY, IMMICH_URL } from './immich'
import { Clean, stripMetadata } from './strip'

export const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Welche dieser Bilder darf der Betrachter herunterladen? Videos noch niemand. Der Admin alle, auch aus der Timeline ohne Album. */
export function allowedDownloads(viewer: Viewer, ids: string[]): string[] {
  const video = getDb().prepare('SELECT 1 FROM asset_video WHERE asset_id = ?')
  const real = Array.from(new Set(ids)).filter((id) => ASSET_ID.test(id) && !video.get(id))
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

export const fileName = (assetId: string, ext: string) => `peduzzi-photos-${assetId.slice(0, 8)}.${ext}`
