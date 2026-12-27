export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getUser } from '@/lib/users'
import { getAdminFromRequest } from '@/lib/auth'
import { viewAs } from '@/lib/access'
import { listGroups } from '@/lib/groups'

export async function GET() {
  const user = await getUser()
  // Nur für den Admin: Auswahl für «Ansehen als»
  const admin = (await getAdminFromRequest()) ? { viewAs: (await viewAs())?.id ?? null, groups: listGroups().map((g) => ({ id: g.id, name: g.name })) } : undefined
  return NextResponse.json({ admin, user: user ? { email: user.email, lang: user.lang, notify: !!user.notify } : null })
}
