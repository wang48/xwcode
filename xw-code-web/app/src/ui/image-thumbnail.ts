// A single 4K screenshot decodes to ~32 MiB. Do not decode a whole gallery
// (or a batch paste) concurrently. A failed image must not stall later jobs.
let pending = Promise.resolve()

export function imageThumbnail(source: Blob | (() => Blob), edge: number, cancelled?: () => boolean): Promise<Blob | undefined> {
  const job = pending.then(async () => {
    if (cancelled?.()) return
    const file = typeof source === 'function' ? source() : source
    const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(file).catch(() => null) : null
    if (!bitmap) {
      // Some browsers accept more images in <img> than in createImageBitmap.
      // Keep the same validation and original preview for those files.
      const image = new Image()
      const url = URL.createObjectURL(file)
      try {
        image.src = url
        await image.decode()
      } finally {
        URL.revokeObjectURL(url)
      }
      return
    }

    try {
      const scale = edge / Math.max(bitmap.width, bitmap.height)
      // Keep small files and potentially animated formats in their original form.
      if (scale >= 1 || cancelled?.() || file.type === 'image/gif' || file.type === 'image/webp') return
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.88))
        return result ?? undefined
      } finally {
        canvas.width = 0
      }
    } finally {
      bitmap.close()
    }
  })
  pending = job.then(() => {}, () => {})
  return job
}
