import type { RoutePolicies } from '../../../packages/core/src/route-policies'
import { mutate } from './api'
import { ConfigForm } from './config-form'

export type PolicyKind = 'rate' | 'cache' | 'circuit'

export async function saveRoutePolicy(id: string, kind: PolicyKind, fields: FormData, csrf: string) {
  const number = (name: string) => Number(fields.get(name))
  let input
  if (kind === 'rate') {
    const refill = number('refill')
    input = {capacity:number('capacity'), refillMilliTokensPerSecond:Math.round(refill * 1000),
      dailyQuota:fields.get('quota') ? number('quota') : null}
  } else if (kind === 'cache') {
    const enabled = fields.has('enabled')
    const publicContract = fields.has('public')
    if (enabled && !publicContract) throw new Error('Confirm the route serves public data before enabling shared caching.')
    input = {enabled, publicContract, ttlSeconds:number('ttl')}
  } else {
    input = {threshold:number('threshold'), cooldownMs:number('cooldown'), probeTimeoutMs:number('probe')}
  }
  return mutate<void>('/api/routes/' + encodeURIComponent(id) + '/' + kind + '-policy','PUT',csrf,input)
}

function NumberField({label, name, min, max, value, step = 1, required = true}: {
  label: string; name: string; min: number; max: number; value: number | ''; step?: number; required?: boolean
}) {
  return <label>{label}<input type="number" name={name} min={min} max={max} step={step} required={required} defaultValue={value}/></label>
}

export function PolicyForm({kind, data, readOnly, save}: {
  kind: PolicyKind; data: RoutePolicies; readOnly: boolean; save: (fields: FormData) => Promise<void>
}) {
  return <fieldset className="policy-fields" disabled={readOnly}><ConfigForm label="Save policy" save={save}>
    {kind === 'rate' && <>
      <p>{data.rate ? 'Route rate limit is active.' : 'Only the API key limit applies. Save a route policy to add a shared limit.'}</p>
      <NumberField name="capacity" label="Burst capacity (requests)" min={1} max={1000} value={data.rate?.capacity ?? 20}/>
      <NumberField name="refill" label="Refill (requests per second)" min={0.001} max={100} step={0.001}
        value={data.rate ? data.rate.refillMilliTokensPerSecond / 1000 : 1}/>
      <NumberField name="quota" label="Daily quota (optional, UTC)" min={1} max={100000} required={false} value={data.rate?.dailyQuota ?? ''}/>
      <p>A full bucket with capacity 20 can admit a burst of 20 requests. At one token per second, it regains one request each second.</p>
    </>}
    {kind === 'cache' && <>
      <p>Shared caching applies to eligible GET responses. Requests with cookies bypass the cache.</p>
      <label className="choice"><input name="enabled" type="checkbox" defaultChecked={data.cache.enabled}/>Enable shared caching</label>
      <label className="choice"><input name="public" type="checkbox" defaultChecked={data.cache.publicContract}/>I confirm this route serves public data.</label>
      <NumberField name="ttl" label="Maximum TTL (seconds)" min={1} max={300} value={data.cache.ttlSeconds}/>
    </>}
    {kind === 'circuit' && <>
      <NumberField name="threshold" label="Consecutive failures before opening" min={1} max={20} value={data.circuit.threshold}/>
      <NumberField name="cooldown" label="Cooldown before recovery probe (ms)" min={1000} max={300000} value={data.circuit.cooldownMs}/>
      <NumberField name="probe" label="Recovery probe lease (ms)" min={500} max={30000} value={data.circuit.probeTimeoutMs}/>
    </>}
    <button type="reset">Discard edits</button>
  </ConfigForm></fieldset>
}
