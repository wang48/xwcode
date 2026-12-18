// Reuse each native formatter for a synchronous batch of rows. The next
// render can pick up a new system time zone without a timer or listener.
function localDateTime(options: Intl.DateTimeFormatOptions) {
  let formatter: Intl.DateTimeFormat | undefined
  return (date: Date | number): string => {
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('zh-CN', options)
      queueMicrotask(() => { formatter = undefined })
    }
    return formatter.format(date)
  }
}

export const formatSessionTimestamp = localDateTime({ dateStyle: 'medium', timeStyle: 'short' })
export const formatQuotaReset = localDateTime({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
export const formatMessageClock = localDateTime({ hour: '2-digit', minute: '2-digit', hour12: false })
export const formatMessageTimestamp = localDateTime({
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
})

/** Compact relative timestamps for the session list. */
export function formatRelativeTime(timestamp: number | undefined, now = Date.now()): string {
  if (timestamp === undefined || !Number.isFinite(timestamp)) return ''
  const diff = now - timestamp

  if (diff < 0) return '刚刚'
  const minute = 60_000
  const hour = 60 * minute

  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`

  const date = new Date(timestamp)
  const today = new Date(now)
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()

  if (sameDay) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return '昨天'
  }

  if (date.getFullYear() === today.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

/** "上次在线" style absolute-ish timestamp for offline hosts. */
export function formatLastSeen(timestamp: number | undefined): string {
  if (timestamp === undefined) return '未知'
  const diff = Date.now() - timestamp
  const hour = 3_600_000
  const day = 24 * hour
  if (diff < hour) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  return `${Math.floor(diff / day)} 天前`
}

function pad(value: number): string {
  return value.toString().padStart(2, '0')
}
