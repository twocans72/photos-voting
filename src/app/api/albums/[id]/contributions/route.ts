export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { findAlbum, viewerFor } from '@/lib/access'
import { choices, contribute, contributionsWithVideos, MAX_BYTES, MAX_PER_DAY, mayContribute, withOwn } from '@/lib/contributions'
import { getDb } from '@/lib/db'
import { readBody } from '@/lib/readBody'
import { getUser } from '@/lib/users'
import { MAX_VIDEO_BYTES, uploadsOf } from '@/lib/videoUploads'

type AlbumRow = { id: number; immich_id: string }

/** Was der Dialog braucht: Name am Foto, Auswahl der Sichtbarkeit und die eigenen Beiträge. */
export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const album = findAlbum<AlbumRow>(viewerFor(user.email), params.id)
  if (!album) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({
    name: user.name,
    allowed: mayContribute(user.email, album.id),
    maxBytes: MAX_BYTES,
    choices: choices(user.email, album.id),
    maxVideoBytes: MAX_VIDEO_BYTES,
    mine: contributionsWithVideos(user.id, album.id),
    uploads: uploadsOf(user.id, album.id),
  })
}

// Jede Datei liegt beim Durchreichen ganz im Speicher, darum nur wenige gleichzeitig
let active = 0
const waiting: (() => void)[] = []
async function slot(): Promise<() => void> {
  if (active >= 6) await new Promise<void>((resolve) => waiting.push(resolve))
  else active++
  return () => {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

/**
 * Ein Bild hochladen; die Datei ist der Inhalt der Anfrage.
 * `groups`: Gruppen-IDs mit Komma, zusätzlich zu den eigenen Gruppen im Album. Pflicht, auch wenn leer.
 */
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status })
  const user = await getUser()
  if (!user) return fail('unauthorized', 401)
  const album = findAlbum<AlbumRow>(viewerFor(user.email), params.id)
  if (!album) return fail('Not found', 404)
  if (!mayContribute(user.email, album.id)) return fail('forbidden', 403)
  if (!user.name) return fail('name_missing', 400)

  const query = request.nextUrl.searchParams
  const wanted = query.get('groups')
  if (wanted === null) return fail('visibility_missing', 400)
  const groups = withOwn(wanted.split(',').filter(Boolean).map(Number), choices(user.email, album.id))
  if (!groups) return fail('visibility_invalid', 400)

  const today = getDb().prepare('SELECT COUNT(*) AS n FROM contributions WHERE user_id = ? AND created_at > ?').get(user.id, Date.now() - 24 * 60 * 60 * 1000) as { n: number }
  if (today.n >= MAX_PER_DAY) return fail('too_many', 429)

  const ms = Number(query.get('date'))
  const date = ms > 0 && ms < Date.now() + 24 * 60 * 60 * 1000 ? new Date(ms) : new Date()
  const release = await slot()
  try {
    const file = await readBody(request, MAX_BYTES)
    if (!file) return fail('too_big', 413)
    const result = await contribute(user, album, file, query.get('name') || '', date, groups)
    if ('error' in result) return fail(result.error, result.error === 'type' ? 415 : result.error === 'taken' ? 409 : 502)
    return NextResponse.json(result)
  } finally {
    release()
  }
}
