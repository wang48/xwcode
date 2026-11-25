/** Normalize unknown thrown values into a human-readable message. */
export function errorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (error instanceof Error) {
    const message = error.message.trim()
    if (message !== '') return message
  }
  if (typeof error === 'string') {
    const message = error.trim()
    if (message !== '') return message
  }
  return fallback
}
