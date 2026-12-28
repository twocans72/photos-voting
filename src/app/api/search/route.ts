export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { searchable, textHits } from '@/lib/search'
import { getUser, getVisitor, ipHash } from '@/lib/users'

/** Grundlage der Suchseite: alle Bilder, die der Betrachter sehen darf, mit ihren Filterwerten. */
export async function GET() {
  return NextResponse.json(searchable(await getViewer(), await getUser(), await getVisitor()))
}

const PER_MINUTE = 30
const recent = new Map<string, number[]>()

/** Jede Suche rechnet auf dem Server ein Modell; darum eine Grenze pro Anschluss. */
function tooFast(ip: string): boolean {
  const now = Date.now()
  recent.forEach((times, key) => times[times.length - 1] < now - 60_000 && recent.delete(key))
  const times = (recent.get(ip) || []).filter((t) => t > now - 60_000)
  if (times.length >= PER_MINUTE) return true
  recent.set(ip, [...times, now])
  return false
}

/** Freitextsuche: IDs der ähnlichsten erlaubten Bilder. Als POST, damit der Suchtext in keinem Zugriffsprotokoll steht. */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 200) : ''
  if (!query) return NextResponse.json({ error: 'empty' }, { status: 400 })
  const only = Array.isArray(body.albums) ? body.albums.filter(Number.isInteger) : []
  if (tooFast(ipHash(request.headers))) return NextResponse.json({ error: 'too_fast' }, { status: 429 })
  try {
    return NextResponse.json({ ids: await textHits(await getViewer(), query, body.lang === 'en' ? 'en' : 'de', only) })
  } catch (err) {
    console.error('[suche] Bildsuche von Immich fehlgeschlagen:', err)
    return NextResponse.json({ error: 'immich' }, { status: 502 })
  }
}
