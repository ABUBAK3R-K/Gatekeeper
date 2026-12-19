export interface Route {
  id: string
  projectId: string
  prefix: string
  method: string
  configVersion: number
}

// Input is the isolated, still-encoded pathname after the project slug.
export function decodePath(path: string): string | null {
  if (!path.startsWith('/') || /\/\/|[?#]/.test(path)) return null
  const segments: string[] = []
  for (const raw of path.split('/')) {
    let segment: string
    try {
      segment = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (segment === '.' || segment === '..' || /[/\\%\x00-\x1f\x7f]/.test(segment)) return null
    segments.push(segment)
  }
  return segments.join('/')
}

export function matchRoute(routes: readonly Route[], method: string, path: string): Route | null {
  const pathname = decodePath(path)
  if (pathname === null) return null
  let best: Route | null = null
  for (const route of routes) {
    if (route.method !== method) continue
    const prefix = route.prefix
    if (prefix !== '/' && pathname !== prefix && !pathname.startsWith(prefix + '/')) continue
    if (!best || prefix.length > best.prefix.length) best = route
  }
  return best
}
