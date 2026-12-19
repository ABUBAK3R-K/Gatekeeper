export const routeMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type RouteMethod = typeof routeMethods[number]

export function isRouteMethod(value: unknown): value is RouteMethod {
  return routeMethods.some(method => method === value)
}
