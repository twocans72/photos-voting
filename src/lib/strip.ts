// Entfernt Standort, Kameradaten und Kommentare aus JPEG und PNG, ohne das Bild
// neu zu rechnen. Es bleibt nur, was die Darstellung braucht: Farbprofil und Drehung.

export interface Clean {
  data: Buffer
  mime: string
  ext: string
}

/** Bereinigte Datei, oder null, wenn sie nicht vollständig verstanden wurde. */
export function stripMetadata(file: Buffer): Clean | null {
  try {
    if (file[0] === 0xff && file[1] === 0xd8) return { data: stripJpeg(file), mime: 'image/jpeg', ext: 'jpg' }
    if (file.readUInt32BE(0) === 0x89504e47) return { data: stripPng(file), mime: 'image/png', ext: 'png' }
  } catch (err) {
    console.error('[download] Metadaten liessen sich nicht entfernen:', err)
  }
  return null
}

/** Drehung aus einem Exif-Block (nach «Exif\0\0»), 1 = keine. */
function orientation(tiff: Buffer): number {
  const le = tiff.toString('latin1', 0, 2) === 'II'
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o))
  const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
  for (let i = 0, n = u16(ifd); i < n; i++) {
    const at = ifd + 2 + i * 12
    if (u16(at) === 0x0112) return u16(at + 8)
  }
  return 1
}

function stripJpeg(b: Buffer): Buffer {
  const out: Buffer[] = []
  let turn = 1
  let i = 2
  for (;;) {
    if (b[i] !== 0xff) throw new Error(`Kein Marker an Stelle ${i}`)
    while (b[i + 1] === 0xff) i++ // Füllbytes
    const marker = b[i + 1]
    if (marker === undefined) throw new Error('Bild ist abgeschnitten')
    if (marker === 0xd9) break // Bildende: Angehängtes (Videos, zweite Bilder) fällt weg
    const length = b.readUInt16BE(i + 2)
    const end = i + 2 + length
    if (length < 2 || end > b.length) throw new Error('Bild ist abgeschnitten')
    const head = b.toString('latin1', i + 4, Math.min(end, i + 16))
    const isApp = marker >= 0xe0 && marker <= 0xef
    if (marker === 0xe1 && head.startsWith('Exif\0\0')) {
      try {
        turn = orientation(b.subarray(i + 10, end))
      } catch {}
    }
    // Von den Zusatzblöcken nur, was die Farben betrifft
    const harmless = head.startsWith('JFIF\0') || head.startsWith('ICC_PROFILE\0') || head.startsWith('Adobe')
    if (isApp ? harmless : marker !== 0xfe) out.push(b.subarray(i, end))
    i = end
    if (marker === 0xda) {
      // Bilddaten bis zum nächsten echten Marker (FF00 und RST gehören dazu)
      const from = i
      while (i < b.length && !(b[i] === 0xff && b[i + 1] !== 0 && b[i + 1] !== 0xff && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
      if (i >= b.length) throw new Error('Bild ist abgeschnitten')
      out.push(b.subarray(from, i))
    }
  }
  const parts = [Buffer.from([0xff, 0xd8])]
  if (turn > 1 && turn <= 8) {
    // Exif-Block, der nur die Drehung enthält
    parts.push(Buffer.from([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]))
  }
  return Buffer.concat([...parts, ...out, Buffer.from([0xff, 0xd9])])
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'iCCP', 'sRGB', 'gAMA', 'cHRM', 'cICP', 'sBIT', 'bKGD', 'pHYs'])

function stripPng(b: Buffer): Buffer {
  const out = [b.subarray(0, 8)]
  for (let i = 8; ; ) {
    const end = i + 12 + b.readUInt32BE(i)
    if (end > b.length) throw new Error('Bild ist abgeschnitten')
    const type = b.toString('latin1', i + 4, i + 8)
    if (PNG_KEEP.has(type)) out.push(b.subarray(i, end))
    if (type === 'IEND') return Buffer.concat(out)
    i = end
  }
}
