/** Inhalt einer Anfrage, oder null, wenn er grösser als `max` ist. Bricht die Verbindung ab, wirft es. */
export async function readBody(request: Request, max: number): Promise<Buffer | null> {
  if (Number(request.headers.get('content-length')) > max) return null
  if (!request.body) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)
    size += value.length
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
}
