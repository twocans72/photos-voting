export interface OwnChange {
  action: 'trash' | 'restore' | 'album' | 'unalbum'
  ids: string[]
  albumId?: number
  /** Rückgängig machen: Die Bilder zählen nicht als neu, es geht keine Mail dafür raus */
  undo?: boolean
}

/** Eigene Bilder in Immich ändern (nur Admin). Scheitert es, kommt der Grund als `error` aus der Antwort. */
export const changeOwn = (body: OwnChange) =>
  fetch('/api/admin/timeline', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
    const d = await r.json().catch(() => ({}))
    return r.ok ? d : Promise.reject(d.error)
  })
