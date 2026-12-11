// Pictures from opened files: bytes → a data URL small enough to send to the student.

const MAX_SIDE = 1800 // like PDF pages: enough for a page, light enough to send

export type Pic = { url: string; f: number }

function mimeOf(d: Uint8Array): string | null {
  if (d[0] === 0x89 && d[1] === 0x50) return 'image/png'
  if (d[0] === 0xff && d[1] === 0xd8) return 'image/jpeg'
  if (d[0] === 0x47 && d[1] === 0x49) return 'image/gif'
  if (d[0] === 0x52 && d[1] === 0x49 && d[8] === 0x57 && d[9] === 0x45) return 'image/webp'
  return null
}

function dataUrl(b: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader()
    r.onload = () => done(r.result as string)
    r.onerror = () => fail(r.error)
    r.readAsDataURL(b)
  })
}

/** A picture's bytes → a data URL no larger than MAX_SIDE, and how much it was shrunk */
export async function picture(data: Uint8Array): Promise<Pic> {
  // a drawn formula: kept as it is (as a picture, so nothing in it can run), it stays sharp at any zoom
  const head = new TextDecoder().decode(data.subarray(0, 300)).trimStart()
  if (data.length < 500_000 && /^(<\?xml|<!--|<svg)/i.test(head)) return { url: `data:image/svg+xml,${encodeURIComponent(new TextDecoder().decode(data))}`, f: 1 }
  const bmp = await createImageBitmap(new Blob([data as BlobPart]))
  // small enough already: its own bytes, or a photo would fade a little with every saving and opening
  const mime = mimeOf(data)
  if (mime && data.length < 1_100_000 && Math.max(bmp.width, bmp.height) <= MAX_SIDE) {
    bmp.close()
    return { url: await dataUrl(new Blob([data as BlobPart], { type: mime })), f: 1 }
  }
  const f = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
  const cv = document.createElement('canvas')
  cv.width = Math.max(1, Math.round(bmp.width * f))
  cv.height = Math.max(1, Math.round(bmp.height * f))
  cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height)
  const real = cv.width / bmp.width
  bmp.close()
  const png = data[0] === 0x89 && data[1] === 0x50
  let url = cv.toDataURL(png ? 'image/png' : 'image/jpeg', 0.85)
  if (url.length > 1_500_000) url = cv.toDataURL('image/jpeg', 0.8) // big screenshots: png is wasteful
  return { url, f: real }
}

/** Points an image object (Fabric JSON) at the picture; the same size on the board, from fewer pixels */
export function shrinkImage(o: Record<string, unknown>, p: Pic) {
  o.src = p.url
  if (p.f >= 1) return
  for (const k of ['width', 'height', 'cropX', 'cropY'] as const) if (typeof o[k] === 'number') o[k] = (o[k] as number) * p.f
  o.scaleX = ((o.scaleX as number) ?? 1) / p.f
  o.scaleY = ((o.scaleY as number) ?? 1) / p.f
}

/** Lines that keep their thickness at any scale (a table's, a figure's) don't follow the objects: thin them too */
function scaleStrokes(objs: Record<string, unknown>[], s: number) {
  for (const o of objs) {
    if (o.strokeUniform) {
      if (typeof o.strokeWidth === 'number') o.strokeWidth *= s
      if (Array.isArray(o.strokeDashArray)) o.strokeDashArray = o.strokeDashArray.map((d: number) => d * s)
    }
    if (Array.isArray(o.objects)) scaleStrokes(o.objects, s)
  }
}

/** Moves and scales Fabric JSON objects about (0, 0): p → p·s + (dx, dy). Any origin works. `strokes`: uniform lines too. */
export function placeJson(objs: Record<string, unknown>[], s: number, dx: number, dy: number, strokes = false) {
  if (strokes) scaleStrokes(objs, s)
  for (const o of objs) {
    o.left = ((o.left as number) ?? 0) * s + dx
    o.top = ((o.top as number) ?? 0) * s + dy
    o.scaleX = ((o.scaleX as number) ?? 1) * s
    o.scaleY = ((o.scaleY as number) ?? 1) * s
  }
}
