export const playgroundPostBody = '{"fixture":true}'
export interface PlaygroundResult {
  method: string
  path: string
  status: number
  elapsedMs: number
  headers: Record<string,string>
  body: string
  truncated: boolean
}
