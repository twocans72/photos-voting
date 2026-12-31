'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useLang } from '@/lib/LanguageContext'
import { pick } from '@/lib/albumText'
import { imgUrl } from '@/lib/photo'
import { useSession } from '@/lib/SessionContext'
import { SiteFooter, SiteHeader } from '@/components/ui'

interface AlbumRow {
  id: number
  title: string
  title_en: string | null
  description: string | null
  description_en: string | null
  asset_count: number
  video_count: number
  cover_asset_id: string | null
  lottery_public: boolean
  rating_count: number
  is_fresh: number
}

export default function HomePage() {
  const [albums, setAlbums] = useState<AlbumRow[] | null>(null)
  const { t, lang } = useLang()
  const { user, ready, openLogin } = useSession()

  useEffect(() => {
    fetch('/api/albums', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => setAlbums(Array.isArray(data) ? data : []))
      .catch(() => setAlbums([]))
  }, [])

  return (
    <>
      <SiteHeader />
      <main>
        <h1 className="display" style={{ fontSize: 'clamp(32px, 4.5vw, 56px)', lineHeight: 1, margin: '14px 20px 20px', color: 'var(--fresh)' }}>
          {t.albums}
        </h1>
        {albums === null ? (
          <div className="albums" aria-busy="true" aria-label={t.loading}>
            {[...Array(5)].map((_, i) => (
              <div key={i} className={`album-card shimmer${i === 0 ? ' big' : ''}`} />
            ))}
          </div>
        ) : albums.length === 0 ? (
          <p style={{ margin: '0 28px', color: 'var(--muted)' }}>{t.noAlbums}</p>
        ) : (
          <div className="albums">
            {albums.map((album, i) => (
              <Link key={album.id} href={`/album/${album.id}`} className={`album-card${i === 0 ? ' big' : ''}`}>
                {album.cover_asset_id && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={imgUrl(album.cover_asset_id, 'preview')} alt="" loading={i < 3 ? 'eager' : 'lazy'} />
                )}
                <span className="shade" />
                <span className="chips">
                  {!!album.is_fresh && <span className="glass chip">{t.fresh}</span>}
                  {album.lottery_public && <span className="glass chip">{t.lottery}</span>}
                </span>
                <span className="meta">
                  <span className="display" style={{ display: 'block', fontSize: i === 0 ? 'clamp(30px, 4.4vw, 60px)' : 'clamp(24px, 2.4vw, 34px)', lineHeight: 1.05 }}>
                    {pick(lang, album.title, album.title_en)}
                  </span>
                  <span style={{ display: 'block', marginTop: 6, fontSize: 14, color: '#d5dbe6' }}>
                    {t.photos(album.asset_count, album.video_count)}
                    {album.rating_count > 0 ? ` · ${t.votes(album.rating_count)}` : ''}
                    {album.description ? ` · ${pick(lang, album.description, album.description_en)}` : ''}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        )}
        {albums !== null && ready && !user && (
          <p style={{ margin: '28px 28px 0', color: 'var(--muted)', fontSize: 14 }}>
            {t.signInForMore}{' '}
            <button onClick={() => openLogin()} style={{ color: 'var(--ink)', textDecoration: 'underline', background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit' }}>
              {t.signIn}
            </button>
          </p>
        )}
      </main>
      <SiteFooter />
    </>
  )
}
