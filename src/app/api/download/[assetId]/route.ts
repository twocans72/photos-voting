export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { canSeeAsset, downloadable, getViewer } from '@/lib/access'
import { IMMICH_API_KEY, IMMICH_URL } from '@/lib/immich'
import { stripMetadata } from '@/lib/strip'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Datei in voller Grösse, ohne Standort und andere Aufnahmedaten. JPEG und PNG
 * bleiben unverändert in der Qualität; von anderen Formaten (HEIC) kommt das JPEG,
 * das Immich daraus gemacht hat. Was sich nicht bereinigen lässt, geht nicht hinaus.
 */
export async function GET(_request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  if (!UUID.test(assetId)) return notFound()
  const viewer = await getViewer()
  if (!canSeeAsset(viewer, assetId) || !downloadable(viewer, [assetId]).has(assetId)) return notFound()

  for (const path of ['original', 'thumbnail?size=fullsize', 'thumbnail?size=preview']) {
    const stop = new AbortController()
    const res = await fetch(`${IMMICH_URL}/api/assets/${assetId}/${path}`, { headers: { 'x-api-key': IMMICH_API_KEY }, cache: 'no-store', signal: stop.signal })
    // Erst am Typ entscheiden: ein RAW muss nicht ganz in den Speicher
    if (!res.ok || !/^image\/(jpeg|png)/.test(res.headers.get('content-type') || '')) {
      stop.abort()
      continue
    }
    const clean = stripMetadata(Buffer.from(await res.arrayBuffer()))
    if (!clean) continue
    return new NextResponse(new Uint8Array(clean.data), {
      headers: {
        'Content-Type': clean.mime,
        'Content-Disposition': `attachment; filename="peduzzi-photos-${assetId.slice(0, 8)}.${clean.ext}"`,
        'Cache-Control': 'private, no-store',
      },
    })
  }
  return NextResponse.json({ error: 'unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } })
}
