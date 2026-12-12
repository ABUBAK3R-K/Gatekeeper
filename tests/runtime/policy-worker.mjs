export { ProjectPolicyState } from './apps/gateway/src/policy-state.ts'

export default {
  async test(controller, env) {
    const ns = env.POLICY_STATE
    const stub = ns.get(ns.idFromName('isolated-project'))
    const request = { keyId:'test-key', routeId:'read', routePolicy:null,
      keyPolicy:{capacity:100,refillMilliTokensPerSecond:0,version:1} }
    const count = EXPECTED_ADMISSIONS === 0 ? 1 : 200
    const results = await Promise.all(Array.from({length:count}, async () => {
      const response = await stub.fetch('https://policy.internal/admit',{method:'POST',body:JSON.stringify(request)})
      if (!response.ok) throw Error('Admission failed: ' + response.status)
      const result = await response.json()
      if (typeof result.allowed !== 'boolean') throw Error('Invalid admission response')
      return result.allowed
    }))
    const admitted = results.filter(Boolean).length
    if (admitted !== EXPECTED_ADMISSIONS) throw Error('Unexpected admission count: ' + admitted)
  },
}
