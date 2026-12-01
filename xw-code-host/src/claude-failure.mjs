// ACP error details can include account identifiers, URLs and authorization
// headers. Send only a recognized category across the Host boundary.
export function classifyClaudeFailure(error) {
  const fields = [error?.code, error?.message, error?.data, error?.data?.detail, error?.data?.details,
    error?.data?.message, error?.data?.errorKind, error?.data?.type, error?.data?.error?.type]
  const text = fields.filter(value => typeof value === 'string' || typeof value === 'number').join(' ').toLowerCase()
  if (/timeout|timed[ -]?out|etimedout/.test(text)) return 'CLAUDE_UPSTREAM_TIMEOUT'
  if (/unauth|auth_required|authenticat|login|log in|sign in|invalid.{0,12}(key|token)|\b401\b|-32000/.test(text)) return 'CLAUDE_AUTH_REQUIRED'
  if (/quota|rate.?limit|usage.?limit|credit balance|out of credits|\b429\b/.test(text)) return 'CLAUDE_USAGE_LIMIT'
  if (/econn|enotfound|network|cannot connect|connection refused|fetch failed/.test(text)) return 'CLAUDE_NETWORK_ERROR'
  if (/forbidden|permission.denied|\b403\b/.test(text)) return 'CLAUDE_ACCESS_DENIED'
  return 'CURSOR_UPSTREAM_ERROR'
}
