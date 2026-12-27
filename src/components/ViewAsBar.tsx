'use client'

import { usePathname } from 'next/navigation'
import { useSession } from '@/lib/SessionContext'

/** Nur für den angemeldeten Admin: zeigt, als wer er die Website gerade sieht, und schaltet um. */
export function ViewAsBar() {
  const path = usePathname()
  const { admin } = useSession()
  if (!admin || path.startsWith('/admin')) return null

  const change = async (value: string) => {
    await fetch('/api/admin/view-as', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ groupId: value ? Number(value) : null }) })
    window.location.reload()
  }

  return (
    <label
      className="glass glass-dk"
      style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 30, display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 20, fontSize: 13, color: 'var(--ink)' }}
    >
      Ansehen als
      <select value={admin.viewAs ?? ''} onChange={(e) => change(e.target.value)} style={{ background: 'var(--ground)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 8, padding: '3px 6px', font: 'inherit' }}>
        <option value="">Admin (alles)</option>
        {admin.groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
    </label>
  )
}
