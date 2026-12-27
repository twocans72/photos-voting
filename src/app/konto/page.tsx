'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useLang } from '@/lib/LanguageContext'
import { useSession } from '@/lib/SessionContext'
import { SiteFooter, SiteHeader } from '@/components/ui'

export default function AccountPage() {
  const router = useRouter()
  const { t, lang, setLang } = useLang()
  const { user, ready, setUser, openLogin, logout } = useSession()

  const [photos, setPhotos] = useState(0)
  const [name, setName] = useState('')
  const [savedName, setSavedName] = useState('')
  const [withPhotos, setWithPhotos] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!user?.email) return
    fetch('/api/account')
      .then((r) => r.json())
      .then((d) => {
        setPhotos(d.contributions || 0)
        setName(d.name || '')
        setSavedName(d.name || '')
      })
      .catch(() => {})
  }, [user?.email])

  const patch = async (body: { lang?: 'de' | 'en'; notify?: boolean; name?: string }) => {
    const r = await fetch('/api/account', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (r.ok) setUser((await r.json()).user)
    return r.ok
  }

  const remove = async () => {
    if (!confirm(t.deleteConfirm)) return
    const r = await fetch('/api/account', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photos: withPhotos }) })
    setFailed(!r.ok)
    if (r.ok) {
      setUser(null)
      router.push('/')
    }
  }

  return (
    <>
      <SiteHeader />
      <main className="page">
        <h1 className="display">{t.accountTitle}</h1>
        {!ready ? (
          <p>{t.loading}</p>
        ) : !user ? (
          <>
            <p>{t.notSignedIn}</p>
            <p style={{ marginTop: 18 }}>
              <button className="pill pill-solid" onClick={() => openLogin()}>
                {t.signIn}
              </button>
            </p>
          </>
        ) : (
          <>
            <p style={{ fontSize: 18, color: 'var(--ink)' }}>{user.email}</p>

            <div className="row">
              <div>{t.language}</div>
              <span className="seg" role="group">
                {(['de', 'en'] as const).map((l) => (
                  <button
                    key={l}
                    aria-pressed={lang === l}
                    onClick={() => {
                      setLang(l)
                      patch({ lang: l })
                    }}
                  >
                    {l === 'de' ? 'Deutsch' : 'English'}
                  </button>
                ))}
              </span>
            </div>

            <div className="row">
              <div>
                <div>{t.notifyLabel}</div>
                <div style={{ fontSize: 13, color: 'var(--muted)' }}>{t.notifyHelp}</div>
              </div>
              <span className="seg" role="group">
                <button aria-pressed={user.notify} onClick={() => patch({ notify: true })}>
                  {t.on}
                </button>
                <button aria-pressed={!user.notify} onClick={() => patch({ notify: false })}>
                  {t.off}
                </button>
              </span>
            </div>

            {savedName && (
              <form
                className="row"
                style={{ flexWrap: 'wrap' }}
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (await patch({ name })) setSavedName(name)
                }}
              >
                <label htmlFor="photo-name">{t.photoName}</label>
                <span style={{ display: 'flex', gap: 10 }}>
                  <input id="photo-name" className="field" maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                  <button className="pill" disabled={!name.trim() || name === savedName}>
                    {t.save}
                  </button>
                </span>
              </form>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 26 }}>
              <Link className="pill" href="/favoriten">
                {t.favoritesTitle}
              </Link>
              <button
                className="pill"
                onClick={async () => {
                  await logout()
                  router.push('/')
                }}
              >
                {t.signOut}
              </button>
            </div>

            <h2>{t.deleteAccount}</h2>
            <p style={{ fontSize: 14 }}>{t.deleteHelp}</p>
            {photos > 0 && (
              <>
                <label style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10 }}>
                  <input type="checkbox" checked={withPhotos} onChange={(e) => setWithPhotos(e.target.checked)} />
                  {t.deletePhotos(photos)}
                </label>
                <p style={{ fontSize: 14 }}>{t.deletePhotosHelp}</p>
              </>
            )}
            {failed && (
              <p role="alert" style={{ color: '#ff9c9c' }}>
                {t.errorGeneric}
              </p>
            )}
            <p style={{ marginTop: 12 }}>
              <button className="pill" style={{ borderColor: '#ff9c9c', color: '#ff9c9c' }} onClick={remove}>
                {t.deleteAccount}
              </button>
            </p>
          </>
        )}
      </main>
      <SiteFooter />
    </>
  )
}
