'use client'

import { ComponentProps, useRef, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { imgUrl, Photo } from '@/lib/photo'

const CONTROLS = 80 // px unten für die Bedienleiste des Browsers
const CORNERS = 56 // px oben am Handy: dort hat iOS Vollbild und Ton

/**
 * Video mit der Bedienleiste des Browsers; ein Klick ins Bild spielt ab oder pausiert.
 * Manche Browser machen das selbst, andere nicht. Darum merkt sich `down`, ob es lief,
 * und danach gilt das Gegenteil, egal, was der Browser schon getan hat. Am Handy gibt
 * es auf der Bedienleiste keinen Klick, dort zählt das Abheben des Fingers.
 */
export function ClickVideo(props: ComponentProps<'video'>) {
  const start = useRef<{ paused: boolean; x: number; y: number; t: number } | null>(null)
  const toggle = (video: HTMLVideoElement) => {
    const from = start.current
    start.current = null
    if (from) setTimeout(() => (from.paused ? video.play().catch(() => {}) : video.pause()), 30)
  }
  return (
    <video
      {...props}
      controls
      autoPlay
      playsInline
      onPointerDown={(e) => {
        const box = e.currentTarget.getBoundingClientRect()
        const top = e.pointerType === 'mouse' ? 0 : CORNERS
        const inside = e.button === 0 && e.clientY >= box.top + top && e.clientY <= box.bottom - CONTROLS
        start.current = inside && e.isPrimary ? { paused: e.currentTarget.paused, x: e.clientX, y: e.clientY, t: e.timeStamp } : null
      }}
      onPointerUp={(e) => {
        const from = start.current
        if (e.pointerType === 'mouse' || !from) return
        if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < 10 && e.timeStamp - from.t < 500) toggle(e.currentTarget)
        else start.current = null // Wischen oder langes Drücken
      }}
      onPointerCancel={() => (start.current = null)}
      onClick={(e) => toggle(e.currentTarget)}
    />
  )
}

/** Video der grossen Ansicht. Mit `key={photo.id}` einsetzen, dann beginnt jedes neu. */
export function VideoPlayer({ photo }: { photo: Photo }) {
  const { t } = useLang()
  const [failed, setFailed] = useState(false)
  if (photo.video?.ready && !failed) {
    return <ClickVideo className="photo" src={`/api/video/${photo.id}`} poster={imgUrl(photo.id, 'preview')} width={photo.w} height={photo.h} aria-label={photo.name} controlsList="nodownload" onError={() => setFailed(true)} />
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
