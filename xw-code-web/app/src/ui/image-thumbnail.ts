// A single 4K screenshot decodes to ~32 MiB. Do not decode a whole gallery
// (or a batch paste) concurrently. A failed image must not stall later jobs.
let pending = Promise.resolve()

export function imageThumbnail(source: Blob | (() => Blob), edge: number, cancelled?: () => boolean): Promise<Blob | undefined> {
  const job = pending.then(async () => {
    if (cancelled?.()) return
    const file = typeof source === 'function' ? source() : source
    const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(file).catch(() => null) : null
    let image: HTMLImageElement | undefined
    let url: string | undefined
    try {
      if (!bitmap) {
        if (cancelled?.()) return
        // Some mobile WebViews accept more images in <img> than in
        // createImageBitmap. Apply the same thumbnail budget in either case.
        image = new Image()
        url = URL.createObjectURL(file)
        image.src = url
        await image.decode()
      }
      const width = bitmap?.width ?? image!.naturalWidth
      const height = bitmap?.height ?? image!.naturalHeight
      const scale = edge / Math.max(width, height)
      // Keep small files and potentially animated formats in their original form.
      if (scale >= 1 || cancelled?.() || file.type === 'image/gif' || file.type === 'image/webp') return
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(bitmap ?? image!, 0, 0, canvas.width, canvas.height)
        const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.88))
        return result ?? undefined
      } finally {
        canvas.width = canvas.height = 0
      }
    } finally {
      bitmap?.close()
      image?.removeAttribute('src')
      if (url) URL.revokeObjectURL(url)
    }
  })
  pending = job.then(() => {}, () => {})
  return job
}
