export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { allowedDownloads, cleanFile, cleanVideo, fileName, isVideo } from '@/lib/download'

/**
 * Ein Bild in voller Grösse oder ein Video, bereinigt. Was sich nicht bereinigen lässt, geht nicht hinaus.
 * Mit `?check` antwortet es bei einem Video nur, ob der Download möglich ist (204).
 */
export async function GET(request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  if (allowedDownloads(await getViewer(), [assetId]).length === 0) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  if (isVideo(assetId)) {
    const check = request.nextUrl.searchParams.has('check')
    const stop = new AbortController()
    const video = await cleanVideo(assetId, check ? 'bytes=0-0' : request.headers.get('range'), AbortSignal.any([request.signal, stop.signal]))
    if (!video) return NextResponse.json({ error: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    if (!check) return video
    stop.abort()
    return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
  }
  const clean = await cleanFile(assetId)
  if (!clean) return NextResponse.json({ error: 'unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } })
  return new NextResponse(new Uint8Array(clean.data), {
    headers: {
      'Content-Type': clean.mime,
      'Content-Disposition': `attachment; filename="${fileName(assetId, clean.ext)}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
