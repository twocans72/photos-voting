'use client'

import { useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { imgUrl, Photo } from '@/lib/photo'

/** Video der grossen Ansicht. Mit `key={photo.id}` einsetzen, dann beginnt jedes neu. */
export function VideoPlayer({ photo }: { photo: Photo }) {
  const { t } = useLang()
  const [failed, setFailed] = useState(false)
  if (photo.video?.ready && !failed) {
    return <video className="photo" src={`/api/video/${photo.id}`} poster={imgUrl(photo.id, 'preview')} width={photo.w} height={photo.h} aria-label={photo.name} controls controlsList="nodownload" autoPlay playsInline onError={() => setFailed(true)} />
  }
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="photo" src={imgUrl(photo.id, 'preview')} alt={photo.name} width={photo.w} height={photo.h} />
      <span className="glass glass-dk video-note" role="status">
        {failed ? t.videoFailed : t.videoPreparing}
      </span>
    </>
  )
}
