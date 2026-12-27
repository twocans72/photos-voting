export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { cleanName, contributionsOf, removeContribution, rename } from '@/lib/contributions'
import { getDb } from '@/lib/db'
import { COOKIE_NAMES, getUser } from '@/lib/users'

/** Name am Foto und Anzahl eigener Beiträge, für die Kontoseite. */
export async function GET() {
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  return NextResponse.json({ name: user.name, contributions: contributionsOf(user.id).length })
}

export async function PATCH(request: NextRequest) {
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  const db = getDb()
  if (body.lang === 'de' || body.lang === 'en') db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(body.lang, user.id)
  if (typeof body.notify === 'boolean') db.prepare('UPDATE users SET notify = ? WHERE id = ?').run(body.notify ? 1 : 0, user.id)
  if (body.name !== undefined) {
    const name = cleanName(body.name)
    if (!name) return NextResponse.json({ error: 'invalid_name' }, { status: 400 })
    rename(user, name)
  }
  const fresh = db.prepare('SELECT email, lang, notify FROM users WHERE id = ?').get(user.id) as { email: string; lang: string; notify: number }
  return NextResponse.json({ user: { email: fresh.email, lang: fresh.lang, notify: !!fresh.notify } })
}

/**
 * Löscht das Konto samt Stimmen, Favoriten, Sitzungen und Gruppenzugehörigkeit.
 * `photos: true` nimmt alle Beiträge mit. Sonst bleiben sie mit dem Namen stehen,
 * ausser denen, die nur die Person selbst sehen konnte.
 */
export async function DELETE(request: NextRequest) {
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const all = (await request.json().catch(() => ({}))).photos === true
  try {
    for (const c of contributionsOf(user.id)) if (all || (c.custom && c.groups.length === 0)) await removeContribution(c.id)
  } catch (err) {
    console.error('[account] Beiträge konnten nicht gelöscht werden:', err)
    return NextResponse.json({ error: 'immich' }, { status: 502 })
  }
  const db = getDb()
  db.transaction(() => {
    // Gruppen hängen an der Adresse, nicht am Konto
    db.prepare('DELETE FROM group_members WHERE email = ?').run(user.email)
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id)
  })()
  const response = NextResponse.json({ ok: true })
  response.cookies.set(COOKIE_NAMES.session, '', { path: '/', maxAge: 0 })
  return response
}
