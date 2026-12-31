export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { getDb } from '@/lib/db'
import { getAsset } from '@/lib/immich'
import { cameraName } from '@/lib/meta'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Angaben zu einem Bild der Timeline: wann, wo, womit, und in welchen Alben der Website es liegt. */
export async function GET(_request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  if (!(await getViewer()).all) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!UUID.test(assetId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const a = await getAsset(assetId)
    const e = a.exifInfo || {}
    const albums = getDb()
      .prepare(
        `SELECT a.id, COALESCE(NULLIF(a.title_de, ''), a.title) AS title, NULLIF(a.title_en, '') AS title_en
         FROM album_assets aa JOIN albums a ON a.id = aa.album_id WHERE aa.asset_id = ? AND a.gone_at IS NULL ORDER BY a.id`
      )
      .all(assetId)
    return NextResponse.json(
      {
        date: (a.localDateTime || a.fileCreatedAt).slice(0, 16),
        place: e.city || null,
        country: e.country || null,
        exif: { camera: cameraName(e.make, e.model), lens: e.lensModel || null, focal: e.focalLength || null, f: e.fNumber || null, exp: e.exposureTime || null, iso: e.iso || null },
        albums,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    )
  } catch (err) {
    console.error('[timeline] Bild nicht gelesen:', err)
    return NextResponse.json({ error: 'immich' }, { status: 502 })
  }
}
