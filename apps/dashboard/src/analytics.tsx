import { useState } from 'react'
import { Resource } from './ui'

type Bucket = {sample_count: number; error_count: number; cache_hits: number; limited_count: number}
export function sampleTotals(rows: Bucket[]) {
  return rows.reduce((sum, row) => ({
    requests: sum.requests + row.sample_count, errors: sum.errors + row.error_count,
    hits: sum.hits + row.cache_hits, limited: sum.limited + row.limited_count
  }), {requests: 0, errors: 0, hits: 0, limited: 0})
}

export function Overview({base}: {base: string}) {
  const [hours, setHours] = useState('24')
  return <><h1>Traffic overview</h1><div className="toolbar"><label>Time window <select value={hours} onChange={e => setHours(e.target.value)}>
    <option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option>
  </select></label></div><Resource<{rows: Bucket[]; successSampleRate: number}> path={base + '/metrics?hours=' + hours}>{(data, refresh) => {
    const totals = sampleTotals(data.rows)
    return <><div className="cards">{Object.entries({'Sampled requests': totals.requests, 'Observed errors': totals.errors,
      'Sampled cache hits': totals.hits, 'Sampled rate limits': totals.limited}).map(([label, value]) =>
      <section key={label}><h2>{label}</h2><strong>{value.toLocaleString()}</strong></section>)}</div>
      <p>Successful requests are sampled at {data.successSampleRate * 100}%. Error collection is budget-limited.</p>
      {!data.rows.length && <p>No samples in this window.</p>}<button onClick={refresh}>Refresh metrics</button></>
  }}</Resource></>
}
type Log = {event_id: string; ts: number; trace_id: string; method: string; status: number; duration_ms: number}
export function Logs({base}: {base: string}) {
  const [after, setAfter] = useState('')
  return <><h1>Request logs</h1><Resource<{rows: Log[]; nextCursor: string | null}> path={base + '/logs?limit=25' + (after ? '&after=' + encodeURIComponent(after) : '')}>{(page, refresh) =>
    <section><h2>Sampled events</h2>{page.rows.length ? <table><thead><tr><th>Time (UTC)</th><th>Method</th><th>Status</th><th>Duration</th><th>Trace ID</th></tr></thead>
      <tbody>{page.rows.map(row => <tr key={row.event_id}><td>{new Date(row.ts).toISOString()}</td><td>{row.method}</td><td>{row.status}</td>
      <td>{row.duration_ms} ms</td><td><code>{row.trace_id}</code></td></tr>)}</tbody></table> : <p>No retained events on this page.</p>}
      <div className="toolbar"><button onClick={() => after ? setAfter('') : refresh()}>Latest events</button>
      {page.nextCursor && <button onClick={() => setAfter(page.nextCursor!)}>Older events</button>}</div></section>
  }</Resource></>
}
