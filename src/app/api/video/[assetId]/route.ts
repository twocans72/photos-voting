export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { canSeeAsset, getViewer } from '@/lib/access'
import { ASSET_ID } from '@/lib/download'
import { openVideo } from '@/lib/videos'

/** Video eines Albums, nur für Leute, die es sehen dürfen. */
export async function GET(request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
  if (!ASSET_ID.test(assetId) || !canSeeAsset(await getViewer(), assetId)) return fail('Not found', 404)
  const res = await openVideo(assetId, request.headers.get('range'), request.signal).catch(() => null)
  return res || fail('not_ready', 503)
}
