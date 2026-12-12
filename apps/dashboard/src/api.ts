export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!path.startsWith('/api/') && path !== '/auth/logout') throw new Error('Invalid API path')
  const response = await fetch(path, { ...options, credentials: 'same-origin', redirect: 'error', cache: 'no-store' })
  if (response.status === 401) {
    location.replace('/login')
    throw new Error('Sign in to access your projects.')
  }
  if (!response.ok) {
    const messages: Record<number, string> = {
      400: 'Check the form values and try again.', 403: 'Access denied. Refresh your session.',
      404: 'This resource is unavailable.', 409: 'This change conflicts with existing configuration.',
      429: 'This project has reached its daily playground limit. It resets at midnight UTC.',
      504: 'The gateway did not respond before the playground deadline.'
    }
    throw new Error(messages[response.status] ?? 'The management service is unavailable. Please retry.')
  }
  return response.status === 204 ? undefined as T : response.json()
}

export function mutate<T>(path: string, method: string, csrf: string, input?: unknown) {
  return request<T>(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    ...(input === undefined ? {} : {body: JSON.stringify(input)}) })
}
