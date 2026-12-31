export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { downloadable, findAlbum, getViewer, visibleAssets } from '@/lib/access'
import { ownContributions } from '@/lib/contributions'
import { creditsFor } from '@/lib/credits'
import { getAlbum, getAlbumAssets, ImmichApiError, ImmichAsset } from '@/lib/immich'
import { cameraName } from '@/lib/meta'
import { isShown, recordAssets } from '@/lib/sync'
import { videoInfo } from '@/lib/videos'

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const viewer = await getViewer()
  const album = findAlbum<{ id: number; immich_id: string }>(viewer, params.id)
  if (!album) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  let assets: ImmichAsset[]
  try {
    assets = await getAlbumAssets(album.immich_id)
  } catch (err) {
    // Fallback for Immich versions that still embed assets in the album response
    const searchStatus = err instanceof ImmichApiError ? err.status : 0
    console.error('[assets] search/metadata failed, falling back to album assets:', err)
    try {
      const immichAlbum = await getAlbum(album.immich_id)
      assets = immichAlbum.assets || []
      if (assets.length === 0 && immichAlbum.assetCount > 0) {
        // Newer Immich: album response carries no assets, so the search failure is the real problem
        console.error(`[assets] album ${album.immich_id} has ${immichAlbum.assetCount} assets but none were returned (search status ${searchStatus})`)
        return NextResponse.json({ error: 'immich_search_failed', status: searchStatus }, { status: 502 })
      }
    } catch (err2) {
      console.error('[assets] Immich album fetch failed:', err2)
      const status = err2 instanceof ImmichApiError ? err2.status : 0
      return NextResponse.json({ error: 'immich_unavailable', status }, { status: 502 })
    }
  }
  const images = assets.filter(isShown)
  // Hält die Bildliste des Albums aktuell: Grundlage für Stimmen und «neue Bilder».
  recordAssets(album.id, images)
  const visible = visibleAssets(viewer, album.id)
  const by = creditsFor(album.id)
  const dl = downloadable(viewer, Array.from(visible))
  const videos = videoInfo()
  const own = ownContributions(viewer.userId)

  return NextResponse.json(
    images.filter((a) => visible.has(a.id)).map((a) => {
      const e = a.exifInfo || {}
      return {
        id: a.id,
        w: a.width || e.exifImageWidth || 4,
        h: a.height || e.exifImageHeight || 3,
        date: a.fileCreatedAt,
        name: a.originalFileName,
        by: by(a.id),
        dl: dl.has(a.id) && videos.get(a.id)?.ready !== false,
        video: videos.get(a.id),
        own: own.has(a.id),
        exif: {
          camera: cameraName(e.make, e.model),
          lens: e.lensModel || null,
          focal: e.focalLength || null,
          f: e.fNumber || null,
          exp: e.exposureTime || null,
          iso: e.iso || null,
        },
      }
    })
  )
}
