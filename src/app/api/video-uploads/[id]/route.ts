export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { mayContribute } from '@/lib/contributions'
import { readBody } from '@/lib/readBody'
import { getUser } from '@/lib/users'
import { append, CHUNK, dropUpload, finish, looksLikeVideo, ownUpload, received } from '@/lib/videoUploads'

type Props = { params: Promise<{ id: string }> }
const fail = (error: string, status: number, more = {}) => NextResponse.json({ error, ...more }, { status })

/** Ein Stück ab `offset`. Passt es nicht, sagt die Antwort (409), wo es weitergeht. Nach dem letzten ist `complete` wahr. */
export async function PUT(request: NextRequest, props: Props) {
  const { id } = await props.params
  const user = await getUser()
  if (!user) return fail('unauthorized', 401)
  if (!ownUpload(user.id, id)) return fail('Not found', 404)
  const offset = Number(request.nextUrl.searchParams.get('offset') || NaN)
  const chunk = await readBody(request, CHUNK).catch(() => undefined)
  if (chunk === undefined) return fail('offline', 400)
  if (!chunk) return fail('too_big', 413)
  // Erst nach dem Lesen: Inzwischen kann dasselbe Stück schon da oder der Upload abgebrochen sein
  const upload = ownUpload(user.id, id)
  if (!upload) return fail('Not found', 404)
  if (upload.state !== 'receiving') return NextResponse.json({ received: upload.size, complete: true })
  if (!mayContribute(user.email, upload.album_id)) return fail('forbidden', 403)
  if (!append(upload, offset, chunk)) return fail('offset', 409, { received: received(id) })
  const have = received(id)
  if (offset === 0 && !looksLikeVideo(id)) {
    dropUpload(id)
    return fail('type', 415)
  }
  if (have < upload.size) return NextResponse.json({ received: have, complete: false })
  if (!(await finish(upload))) return fail('type', 415)
  return NextResponse.json({ received: have, complete: true })
}

/** Abbrechen, und das bisher Hochgeladene löschen. */
export async function DELETE(_request: NextRequest, props: Props) {
  const { id } = await props.params
  const user = await getUser()
  if (!user || !ownUpload(user.id, id)) return fail('Not found', 404)
  return dropUpload(id) ? NextResponse.json({ ok: true }) : fail('busy', 409)
}
