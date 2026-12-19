import { matchRoute, type Route } from './match-route.ts'

interface RouteDatabase {
  prepare(sql: string): {
    bind(...values: string[]): {
      all<T>(): Promise<{ results: T[] }>
    }
  }
}

export async function lookupRoute(db: RouteDatabase, slug: string, method: string, path: string) {
  const { results } = await db.prepare(`
    SELECT r.id, r.project_id AS projectId, r.prefix, r.method, r.config_version AS configVersion
    FROM projects AS p JOIN routes AS r ON r.project_id = p.id
    WHERE p.slug = ? AND p.status = 'active' AND r.method = ? AND r.enabled = 1
  `).bind(slug, method).all<Route>()
  return matchRoute(results, method, path)
}
