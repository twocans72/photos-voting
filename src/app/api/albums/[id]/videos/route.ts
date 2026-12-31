export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { findAlbum, viewerFor } from '@/lib/access'
import { choices, MAX_PER_DAY, mayContribute, withOwn } from '@/lib/contributions'
import { getDb } from '@/lib/db'
import { getUser } from '@/lib/users'
import { beginUpload, CHUNK, MAX_VIDEO_BYTES } from '@/lib/videoUploads'

/**
 * Beginnt ein Video oder setzt es fort: { name, size, date, groups }. Die Antwort nennt die ID,
 * wie viel schon da ist und wie gross die Stücke sein dürfen (PUT /api/video-uploads/<id>).
 */
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status })
  const user = await getUser()
  if (!user) return fail('unauthorized', 401)
  const album = findAlbum<{ id: number }>(viewerFor(user.email), params.id)
  if (!album) return fail('Not found', 404)
  if (!mayContribute(user.email, album.id)) return fail('forbidden', 403)
  if (!user.name) return fail('name_missing', 400)

  const body = await request.json().catch(() => null)
  if (!Array.isArray(body?.groups)) return fail('visibility_missing', 400)
  const groups = withOwn(body.groups, choices(user.email, album.id))
  if (!groups) return fail('visibility_invalid', 400)
  const { size } = body
  if (!Number.isSafeInteger(size) || size <= 0) return fail('type', 400)
  if (size > MAX_VIDEO_BYTES) return fail('too_big', 413)

  const today = getDb().prepare('SELECT COUNT(*) AS n FROM contributions WHERE user_id = ? AND created_at > ?').get(user.id, Date.now() - 24 * 60 * 60 * 1000) as { n: number }
  if (today.n >= MAX_PER_DAY) return fail('too_many', 429)

  const ms = Number(body.date)
  const date = Number.isSafeInteger(ms) && ms > 0 && ms < Date.now() + 24 * 60 * 60 * 1000 ? ms : Date.now()
  const result = beginUpload(user.id, album.id, { name: String(body.name || '').slice(0, 255), size, date }, groups)
  if ('error' in result) return fail(result.error, 429)
  return NextResponse.json({ ...result, chunk: CHUNK })
}
