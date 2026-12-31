export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { ipHash } from '@/lib/users'
import { verifyPassword, generateToken, createAdminSession, hashPassword } from '@/lib/auth'

const MAX_WRONG = 10
const WINDOW = 15 * 60 * 1000
const wrong = new Map<string, number[]>()

export async function POST(request: NextRequest) {
  // Gegen Durchprobieren: nach zu vielen falschen Passwörtern ist dieser Anschluss eine Weile gesperrt
  const now = Date.now()
  wrong.forEach((times, key) => times[times.length - 1] < now - WINDOW && wrong.delete(key))
  const ip = ipHash(request.headers)
  const misses = (wrong.get(ip) || []).filter((t) => t > now - WINDOW)
  if (misses.length >= MAX_WRONG) return NextResponse.json({ error: 'Zu viele Versuche, bitte in 15 Minuten nochmals' }, { status: 429 })
  const { username, password } = await request.json()
  const db = getDb()
  const count = (db.prepare('SELECT COUNT(*) as count FROM admins').get() as { count: number }).count
  if (count === 0) {
    db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('admin', hashPassword(process.env.ADMIN_PASSWORD || 'changeme'))
  }
  const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username) as { password_hash: string } | undefined
  if (!admin || !verifyPassword(password, admin.password_hash)) {
    wrong.set(ip, [...misses, now])
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
  }
  wrong.delete(ip)
  const token = generateToken()
  createAdminSession(token)
  const response = NextResponse.json({ success: true })
  response.cookies.set('admin_token', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 86400, path: '/' })
  return response
}
