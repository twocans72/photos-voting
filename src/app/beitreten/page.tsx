'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useLang } from '@/lib/LanguageContext'
import { useSession } from '@/lib/SessionContext'
import { SiteFooter, SiteHeader } from '@/components/ui'

/** Ziel des Einladungslinks einer Gruppe: /beitreten?t=… Nach dem Anmelden führt der Mail-Link hierher zurück. */
export default function JoinPage() {
  const { t } = useLang()
  const { user, ready, openLogin } = useSession()
  const [state, setState] = useState<'loading' | 'login' | 'invalid' | 'error' | { group: string }>('loading')

  useEffect(() => {
    if (!ready) return
    const token = new URLSearchParams(window.location.search).get('t') || ''
    fetch('/api/groups/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })
      .then(async (r) => setState(r.ok ? { group: (await r.json()).group } : r.status === 401 ? 'login' : r.status === 404 ? 'invalid' : 'error'))
      .catch(() => setState('error'))
  }, [ready, user?.email])

  return (
    <>
      <SiteHeader />
      <main className="page">
        <h1 className="display">{t.joinTitle}</h1>
        {state === 'loading' ? (
          <p role="status">{t.loading}</p>
        ) : state === 'login' ? (
          <>
            <p>{t.joinText}</p>
            <p style={{ marginTop: 18 }}>
              <button className="pill pill-solid" onClick={() => openLogin()}>
                {t.signIn}
              </button>
            </p>
          </>
        ) : (
          <>
            <p>{state === 'invalid' ? t.joinInvalid : state === 'error' ? t.errorGeneric : t.joinDone(state.group)}</p>
            <p style={{ marginTop: 18 }}>
              <Link className="pill pill-solid" href="/">
                {t.toAlbums}
              </Link>
            </p>
          </>
        )}
      </main>
      <SiteFooter />
    </>
  )
}
