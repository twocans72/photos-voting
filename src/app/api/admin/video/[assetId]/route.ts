export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { playback } from '@/lib/immich'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges']

/** Video der Timeline. `Range` geht durch, sonst lässt sich nicht spulen (und Safari spielt gar nichts). */
export async function GET(request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  if (!(await getViewer()).all) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!UUID.test(assetId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Fenster zu: auch bei Immich aufhören
  const res = await playback(assetId, request.headers.get('range'), request.signal).catch(() => null)
  if (!res || !res.ok) return NextResponse.json({ error: 'Not found' }, { status: res?.status === 416 ? 416 : 404, headers: { 'Cache-Control': 'no-store' } })
  const headers = new Headers({ 'Cache-Control': 'private, no-store' })
  for (const h of PASS) if (res.headers.get(h)) headers.set(h, res.headers.get(h)!)
  return new NextResponse(res.body, { status: res.status, headers })
}
