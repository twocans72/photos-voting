export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getViewer } from '@/lib/access'
import { searchable } from '@/lib/search'
import { getUser, getVisitor } from '@/lib/users'

/** Grundlage der Suchseite: alle Bilder, die der Betrachter sehen darf, mit ihren Filterwerten. */
export async function GET() {
  return NextResponse.json(searchable(await getViewer(), await getUser(), await getVisitor()))
}
