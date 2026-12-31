import { getDb } from './db'

export interface GroupRow {
  id: number
  name: string
  is_public: number
  can_download: number
  can_people: number
  is_default: number
  invite_token: string | null
}

export interface Member {
  email: string
  via: 'admin' | 'link'
  created_at: number
  last_login: number | null
}

/** Alle Gruppen, «Öffentlich» zuerst. */
export function listGroups(): GroupRow[] {
  return getDb().prepare('SELECT id, name, is_public, can_download, can_people, is_default, invite_token FROM groups ORDER BY is_public DESC, name COLLATE NOCASE').all() as GroupRow[]
}

export function members(groupId: number): Member[] {
  return getDb()
    .prepare(
      `SELECT m.email, m.via, m.created_at, u.last_login FROM group_members m LEFT JOIN users u ON u.email = m.email
       WHERE m.group_id = ? ORDER BY m.email COLLATE NOCASE`
    )
    .all(groupId) as Member[]
}

export function addMember(groupId: number, email: string, via: 'admin' | 'link'): boolean {
  return getDb().prepare('INSERT OR IGNORE INTO group_members (group_id, email, via, created_at) VALUES (?, ?, ?, ?)').run(groupId, email, via, Date.now()).changes > 0
}

/** Zieht Adressen aus frei getipptem oder eingefügtem Text, auch «Name <adresse>». */
export function parseEmails(text: string): { emails: string[]; invalid: string[] } {
  const emails = new Set<string>()
  const invalid: string[] = []
  for (const part of text.split(/[\n,;]+/)) {
    const raw = part.trim()
    if (!raw) continue
    const inner = raw.match(/<([^<>]+)>/)
    for (const word of inner ? [inner[1].trim()] : raw.split(/\s+/)) {
      if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(word) && word.length <= 200) emails.add(word.toLowerCase())
      else invalid.push(word)
    }
  }
  return { emails: Array.from(emails), invalid }
}

/** Prüft eine Liste von Gruppen-IDs aus einer Anfrage; null, wenn etwas nicht stimmt. */
export function validGroupIds(input: unknown): number[] | null {
  if (!Array.isArray(input)) return null
  const known = new Set(listGroups().map((g) => g.id))
  const ids = Array.from(new Set(input))
  return ids.every((id) => typeof id === 'number' && known.has(id)) ? (ids as number[]) : null
}
