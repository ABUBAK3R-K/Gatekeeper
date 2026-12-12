/** Management paths are ASCII segment paths, relative to an approved service binding. */
export function isConfigPath(value: string): boolean {
  return value.length <= 512 && /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/.test(value)
    && !value.split('/').some(segment => segment === '.' || segment === '..')
}
