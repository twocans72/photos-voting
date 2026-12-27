export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { canSeeAsset, getViewer, validSignature } from '@/lib/access'
import { getAdminFromRequest } from '@/lib/auth'
import { IMMICH_URL, IMMICH_API_KEY } from '@/lib/immich'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Vorschaubild aus Immich, nur für Leute, die es sehen dürfen (oder mit signiertem Link aus einer Mail). */
export async function GET(request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const params = await props.params
  const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const { assetId } = params
  const query = request.nextUrl.searchParams
  const size = query.get('size') === 'preview' ? 'preview' : 'thumbnail'
  // Die ID landet in der Adresse von Immich, deshalb nur echte UUIDs durchlassen
  if (!UUID.test(assetId)) return notFound()

  const signed = size === 'preview' && validSignature(assetId, query.get('e'), query.get('s'))
  // Der Admin braucht die Bilder auch, während er die Website als Gruppe ansieht
  if (!signed && !(await getAdminFromRequest()) && !canSeeAsset(await getViewer(), assetId)) return notFound()

  const res = await fetch(`${IMMICH_URL}/api/assets/${assetId}/thumbnail?size=${size}`, {
    headers: { 'x-api-key': IMMICH_API_KEY },
    cache: 'no-store',
  })
  if (!res.ok) return notFound()

  return new NextResponse(await res.arrayBuffer(), {
    headers: {
      'Content-Type': res.headers.get('content-type') || 'image/jpeg',
      // Nur im Browser der Person, nie in geteilten Zwischenspeichern
      'Cache-Control': 'private, max-age=86400',
      Vary: 'Cookie',
    },
  })
}
