export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { allowedDownloads, cleanFile, fileName } from '@/lib/download'

/** Ein Bild in voller Grösse, bereinigt. Was sich nicht bereinigen lässt, geht nicht hinaus. */
export async function GET(_request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  if (allowedDownloads(await getViewer(), [assetId]).length === 0) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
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
