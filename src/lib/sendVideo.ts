export interface VideoProgress {
  progress?: number
  waiting?: boolean
}

const WAITS = [2, 5, 10, 20, 30, 60, 60] // Sekunden zwischen den Versuchen, rund drei Minuten

/** Wartet, oder macht sofort weiter, wenn der Browser wieder Netz meldet. */
const pause = (sec: number) =>
  new Promise<void>((resolve) => {
    const go = () => {
      clearTimeout(timer)
      window.removeEventListener('online', go)
      resolve()
    }
    const timer = setTimeout(go, sec * 1000)
    window.addEventListener('online', go)
  })

interface Answer {
  status: number
  data: { id?: string; received?: number; chunk?: number; complete?: boolean; error?: string }
}

function put(url: string, body: Blob, onSent: (bytes: number) => void): Promise<Answer> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (e) => onSent(e.loaded)
    xhr.onload = () => {
      let data = {}
      try {
        data = JSON.parse(xhr.responseText)
      } catch {}
      resolve({ status: xhr.status, data })
    }
    xhr.onerror = () => resolve({ status: 0, data: {} })
    xhr.send(body)
  })
}

/** Lädt ein Video in Stücken hoch und setzt nach einem Unterbruch fort. Gibt den Fehler zurück, oder null. */
export async function sendVideo(albumId: string, file: File, groups: number[], report: (p: VideoProgress) => void): Promise<string | null> {
  let id = ''
  let from = 0
  let size = 0 // eines Stücks
  let misses = 0
  for (;;) {
    let r: Answer
    if (!id) {
      const body = JSON.stringify({ name: file.name, size: file.size, date: file.lastModified, groups })
      r = await fetch(`/api/albums/${albumId}/videos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then(
        async (res) => ({ status: res.status, data: await res.json().catch(() => ({})) }),
        () => ({ status: 0, data: {} })
      )
    } else {
      const start = from
      r = await put(`/api/video-uploads/${id}?offset=${start}`, file.slice(start, start + size), (sent) => report({ progress: Math.min(1, (start + sent) / file.size), waiting: false }))
    }
    if (r.data.complete) return null
    // 409: Der Server hat mehr oder weniger als gedacht, z.B. weil nur seine Antwort verloren ging
    if ((r.status === 200 || r.status === 409) && typeof r.data.received === 'number') {
      if (r.data.id) {
        id = r.data.id
        size = r.data.chunk || 1
      }
      const moved = r.status === 200 || r.data.received !== from
      from = r.data.received
      report({ progress: from / file.size, waiting: false })
      if (moved) {
        misses = 0
        continue
      }
    } else if (r.status !== 0 && r.status < 500 && r.data.error !== 'offline') {
      return r.data.error || 'failed'
    }
    if (misses >= WAITS.length) return 'offline'
    report({ waiting: true })
    await pause(WAITS[misses++])
  }
}
