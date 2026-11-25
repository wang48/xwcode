/** Read the Relay's public health endpoint, including the desktop LAN sharing hint. */
export async function readServerHealth(server: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(new URL('/healthz', server), {
    signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
  })
  if (!response.ok || (await response.json())?.status !== 'ok') throw new Error('服务器暂时不可达')
  return response.headers.get('X-DSH-LAN')
}
