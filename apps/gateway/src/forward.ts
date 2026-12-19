const limit = 64 * 1024

export class GatewayError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function readBody(request: Request) {
  const oversized = () => new GatewayError(413, 'BODY_TOO_LARGE', 'Request exceeds 64 KiB.')
  if (Number(request.headers.get('content-length')) > limit) throw oversized()
  if (!request.body) return null
  const reader = request.body.getReader()
  const buffer = new Uint8Array(limit)
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return buffer.subarray(0, length)
      if (length + value.byteLength > limit) {
        void reader.cancel().catch(() => {})
        throw oversized()
      }
      buffer.set(value, length)
      length += value.byteLength
    }
  } finally { reader.releaseLock() }
}

export function filteredHeaders(input: Headers) {
  const headers = new Headers(input)
  const nominated = (input.get('connection') ?? '').split(',').map(name => name.trim().toLowerCase())
  const removed = new Set([...nominated, 'connection', 'keep-alive', 'proxy-authenticate',
    'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection',
    'authorization', 'cookie', 'set-cookie', 'host', 'forwarded', 'content-length',
    'x-real-ip', 'true-client-ip', 'x-api-key', 'x-request-id'])
  input.forEach((_, name) => {
    if (removed.has(name) || /^(cf-|x-forwarded-|x-gatekeeper-)/.test(name)) headers.delete(name)
  })
  return headers
}

export async function forwardDemo(service: { fetch(request: Request): Promise<Response> },
  request: Request, base: string, suffix: string, body: Awaited<ReturnType<typeof readBody>>, timeoutMs: number) {
  if (!/^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/.test(base)
      || base.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new GatewayError(503, 'CONFIG_UNAVAILABLE', 'Origin configuration unavailable.')
  }
  const url = new URL('https://demo.internal')
  url.pathname = suffix ? base.replace(/\/$/, '') + suffix : base
  url.search = new URL(request.url).search
  const signal = AbortSignal.timeout(timeoutMs)
  let response
  let onDeadline: (() => void) | undefined
  try {
    const pending = service.fetch(new Request(url, {
      method: request.method, body, headers: filteredHeaders(request.headers), redirect: 'manual', signal,
    }))
    const deadline = new Promise<never>((_,reject) => {
      onDeadline = () => reject(signal.reason)
      signal.addEventListener('abort',onDeadline,{once:true})
    })
    response = await Promise.race([pending,deadline])
  } catch {
    if (signal.aborted) throw new GatewayError(504, 'UPSTREAM_TIMEOUT', 'Demo origin timed out.')
    throw new GatewayError(502, 'UPSTREAM_ERROR', 'Demo origin unavailable.')
  } finally { if (onDeadline) signal.removeEventListener('abort',onDeadline) }
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    void response.body?.cancel().catch(() => {})
    throw new GatewayError(502, 'UPSTREAM_REDIRECT', 'Origin redirect rejected.')
  }
  return response
}
